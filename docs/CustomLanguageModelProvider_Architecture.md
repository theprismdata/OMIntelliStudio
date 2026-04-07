# Custom Language Model Provider 구조 분석

## 개요

IntelliStudio의 Custom Language Model Provider는 사용자 정의 LLM(vLLM, OpenAI, Anthropic 등)을 VS Code 채팅 인터페이스에 통합하는 시스템입니다.

## 아키텍처 다이어그램

```
┌─────────────────────────────────────────────────────────────────┐
│                    Workbench Startup                              │
└────────────────────┬────────────────────────────────────────────┘
                     │
                     ├──> chat.contribution.ts (imports)
                     │
                     v
    ┌────────────────────────────────────────────────────────────┐
    │   CustomLanguageModelProviderContribution                   │
    │   (IWorkbenchContribution + Service)                        │
    │   - InstantiationType: Eager (중요!)                        │
    └────────────┬───────────────────────────────────────────────┘
                 │
                 ├──> 1. Register Vendor Descriptors
                 │    (openai, anthropic, sonnet, vllm)
                 │
                 ├──> 2. Register Vendor Providers
                 │    (CustomVendorProvider per vendor)
                 │
                 └──> 3. Listen to Group Changes
                      (onDidChangeLanguageModelGroups)
                      
┌─────────────────────────────────────────────────────────────────┐
│                Configuration Layer                               │
├─────────────────────────────────────────────────────────────────┤
│  LanguageModelsConfigurationService                             │
│  - Loads: chatLanguageModels.json                               │
│  - Watches file changes                                          │
│  - Fires: onDidChangeLanguageModelGroups                        │
└────────────┬────────────────────────────────────────────────────┘
             │
             v
    ┌────────────────────────────────────────────┐
    │   ILanguageModelsProviderGroup             │
    │   {                                        │
    │     vendor: "vllm",                        │
    │     name: "CEN-35B",                       │
    │     baseUrl: "http://...",                 │
    │     apiKey: "...",                         │
    │     models: ["CEN-35B"],                   │
    │     defaultModel: "CEN-35B",               │
    │     endpointVersion: "v1"                  │
    │   }                                        │
    └────────────┬───────────────────────────────┘
                 │
                 v
    ┌────────────────────────────────────────────┐
    │   CustomVendorProvider (per vendor)        │
    │   - Implements: ILanguageModelChatProvider │
    │   - Registered with: ILanguageModelsService│
    └────────────┬───────────────────────────────┘
                 │
                 ├──> provideLanguageModelChatInfo()
                 │    - Called by service with group config
                 │    - Returns model metadata + identifier
                 │    - Caches: modelId → connection config
                 │
                 └──> sendChatRequest()
                      - Retrieves cached connection config
                      - Routes to appropriate adapter:
                        * vllmAdapter
                        * openAIAdapter
                        * anthropicAdapter

┌─────────────────────────────────────────────────────────────────┐
│                  Model Registration Flow                         │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  1. ILanguageModelsService.registerLanguageModelProvider()      │
│     ↓                                                            │
│  2. Service calls provider.provideLanguageModelChatInfo()       │
│     with group configuration                                     │
│     ↓                                                            │
│  3. Provider creates model identifiers:                         │
│     "vllm/CEN-35B/CEN-35B"                                      │
│     ↓                                                            │
│  4. Model appears in:                                           │
│     - languageModelsService.getLanguageModelIds()               │
│     - Model picker UI                                            │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

## 핵심 컴포넌트

### 1. CustomLanguageModelProviderContribution

**역할**: 메인 진입점이자 서비스 구현

**책임**:
- Vendor descriptors 등록 (각 vendor의 JSON schema)
- Vendor providers 등록 (실제 chat provider 구현)
- Configuration 변경 감지 및 provider 갱신
- Connection 테스트 서비스 제공

**위치**: `src/vs/workbench/contrib/chat/browser/customLanguageModelProviderContribution.ts`

**중요 코드**:
```typescript
export class CustomLanguageModelProviderContribution 
    extends Disposable 
    implements IWorkbenchContribution, ICustomLanguageModelProviderService {
    
    constructor(
        @ILanguageModelsService private readonly _languageModelsService,
        @ILanguageModelsConfigurationService private readonly _languageModelsConfigurationService,
        @IRequestService private readonly _requestService,
        @ILogService private readonly _logService,
        @IWorkspaceFileIndexService private readonly _fileIndexService,
        @IFilePathResolver private readonly _filePathResolver,
    ) {
        super();
        this._registerVendorDescriptors();
        this._registerVendorProviders();
        this._register(
            this._languageModelsConfigurationService.onDidChangeLanguageModelGroups(
                changedGroups => this._onGroupsChanged(changedGroups)
            )
        );
    }
}

// 서비스 등록
registerSingleton(
    ICustomLanguageModelProviderService, 
    CustomLanguageModelProviderContribution, 
    InstantiationType.Eager  // ⚠️ 핵심: Eager 초기화 필요!
);
```

### 2. CustomVendorProvider

**역할**: 각 vendor별 실제 chat provider 구현

**책임**:
- `provideLanguageModelChatInfo()`: 설정된 모델 정보 반환
- `sendChatRequest()`: 실제 LLM API 호출
- `provideTokenCount()`: 토큰 수 추정
- Model ID와 connection config 캐싱

**모델 ID 형식**: `{vendor}/{groupName}/{modelName}`
- 예: `vllm/CEN-35B/CEN-35B`

**중요 메서드**:
```typescript
async provideLanguageModelChatInfo(
    options: ILanguageModelChatInfoOptions,
    _token: CancellationToken
): Promise<ILanguageModelChatMetadataAndIdentifier[]> {
    const configuration = options.configuration;
    const baseUrl = configuration['baseUrl'];
    const models = configuration['models'];
    
    // 각 모델에 대해 identifier와 metadata 생성
    for (const modelName of models) {
        const identifier = `${this._vendor}/${options.group}/${modelName}`;
        this._modelConfigs.set(identifier, {
            baseUrl, apiKey, modelName, groupName, vendor, endpointVersion
        });
        result.push({ identifier, metadata: {...} });
    }
    return result;
}

async sendChatRequest(
    modelId: string,
    messages: IChatMessage[],
    _from: ExtensionIdentifier | undefined,
    options: { [name: string]: unknown },
    token: CancellationToken
): Promise<ILanguageModelChatResponse> {
    const config = this._modelConfigs.get(modelId);
    
    if (config.vendor === 'vllm') {
        return sendVllmChatRequest(config, messages, ...);
    }
    // ... other vendors
}
```

### 3. LanguageModelsConfigurationService

**역할**: `chatLanguageModels.json` 파일 관리

**책임**:
- JSON 파일 로드 및 파싱
- 파일 변경 감시 (FileWatcher)
- 변경 이벤트 발생 (`onDidChangeLanguageModelGroups`)
- CRUD 작업 (add/update/remove groups)

**위치**: `src/vs/workbench/contrib/chat/browser/languageModelsConfigurationService.ts`

**설정 파일 위치**:
- 개발 모드: `%APPDATA%/code-oss-dev/User/chatLanguageModels.json`
- 패키징: `%APPDATA%/IntelliStudio/User/chatLanguageModels.json`

**기본 설정**:
```typescript
const DEFAULT_LANGUAGE_MODELS_CONFIGURATION: LanguageModelsProviderGroups = [
    {
        vendor: 'openai',
        name: 'OpenAI',
        models: ['gpt-4o', 'gpt-4o-mini', 'o3-mini'],
    },
    {
        vendor: 'anthropic',
        name: 'Anthropic',
        models: ['claude-opus-4-5', 'claude-sonnet-4-5', 'claude-3-5-haiku-latest'],
    },
    {
        vendor: 'vllm',
        name: 'vLLM',
        baseUrl: 'http://10.10.41.160:8080',
        apiKey: '1234',
        models: ['CEN-35B'],
        defaultModel: 'CEN-35B',
        endpointVersion: 'v1',
    },
];
```

## 초기화 순서 (정상 흐름)

```
1. Workbench 시작
   ↓
2. chat.contribution.ts 로드
   - import './customLanguageModelProviderContribution.js'
   ↓
3. CustomLanguageModelProviderContribution 서비스 등록
   - registerSingleton(..., InstantiationType.Eager)
   ↓
4. DI 컨테이너가 Eager 서비스를 즉시 생성
   ↓
5. Constructor 실행:
   a. _registerVendorDescriptors()
      - openai, anthropic, sonnet, vllm descriptor 등록
   b. _registerVendorProviders()
      - 각 vendor에 대해 CustomVendorProvider 생성 및 등록
      - ILanguageModelsService.registerLanguageModelProvider()
   c. Configuration 변경 리스너 등록
      - onDidChangeLanguageModelGroups 구독
   ↓
6. LanguageModelsConfigurationService가 chatLanguageModels.json 로드
   ↓
7. 설정 파일에 groups가 있으면:
   - onDidChangeLanguageModelGroups 이벤트 발생
   ↓
8. CustomLanguageModelProviderContribution._onGroupsChanged() 실행
   - provider.invalidate() 호출
   ↓
9. provider.invalidate():
   - _onDidChange.fire() 발생
   ↓
10. ILanguageModelsService가 provider.provideLanguageModelChatInfo() 호출
    - group configuration 전달
    ↓
11. Provider가 모델 ID와 metadata 반환:
    - "vllm/CEN-35B/CEN-35B"
    ↓
12. 모델이 languageModelsService에 등록됨
    - getLanguageModelIds()에서 조회 가능
    - Model picker UI에 표시
    ↓
13. 사용자가 채팅 요청 시:
    - SetupAgent.doInvoke()에서 모델 ID 확인
    - 모델이 발견되면 즉시 채팅 시작
```

## 발견된 문제

### 문제 1: Delayed Instantiation (해결됨)

**증상**:
- 모델 ID가 등록되지 않음
- 30초 타임아웃 발생
- Provider 로그가 전혀 나타나지 않음

**원인**:
```typescript
registerSingleton(
    ICustomLanguageModelProviderService, 
    CustomLanguageModelProviderContribution, 
    InstantiationType.Delayed  // ❌ 문제!
);
```

`InstantiationType.Delayed`는 서비스가 **명시적으로 요청될 때까지** 인스턴스를 생성하지 않습니다. 하지만 이 서비스를 직접 요청하는 코드가 없어서:
1. Constructor가 실행되지 않음
2. Vendor providers가 등록되지 않음
3. 모델이 등록되지 않음

**해결**:
```typescript
registerSingleton(
    ICustomLanguageModelProviderService, 
    CustomLanguageModelProviderContribution, 
    InstantiationType.Eager  // ✅ 해결!
);
```

`InstantiationType.Eager`로 변경하면 workbench 시작 시 즉시 서비스가 생성됩니다.

### 문제 2: 타이밍 이슈 (처리됨)

Provider 등록과 설정 로드 사이의 타이밍 gap을 처리하기 위해:

```typescript
private _registerVendorProviders(): void {
    const allGroups = this._languageModelsConfigurationService.getLanguageModelsProviderGroups();
    
    for (const vendor of CUSTOM_VENDORS) {
        const provider = new CustomVendorProvider(vendor, ...);
        const registration = this._languageModelsService.registerLanguageModelProvider(vendor, provider);
        
        // 타이밍 gap 처리: 이미 로드된 groups가 있으면 즉시 invalidate
        const hasGroupsForVendor = allGroups.some(g => g.vendor === vendor);
        if (hasGroupsForVendor) {
            this._logService.info(`[CustomLM] Pre-existing groups for vendor '${vendor}', triggering initial resolution`);
            provider.invalidate();  // onDidChange 이벤트 발생 → provideLanguageModelChatInfo 호출
        }
    }
}
```

## 지원되는 Vendor 타입

### 1. vLLM
- **특징**: 로컬 또는 사내 서버
- **필수 설정**: `baseUrl`, `models`
- **선택 설정**: `apiKey`, `endpointVersion` (v1/v3)
- **Adapter**: `vllmAdapter.ts`

### 2. OpenAI
- **특징**: OpenAI API 호환
- **필수 설정**: `apiKey`, `models`
- **기본 baseUrl**: `https://api.openai.com`
- **Adapter**: `openAIAdapter.ts`

### 3. Anthropic / Sonnet
- **특징**: Claude API
- **필수 설정**: `apiKey`, `models`
- **기본 baseUrl**: `https://api.anthropic.com`
- **Adapter**: `anthropicAdapter.ts`

## 설정 예시

### chatLanguageModels.json

```json
[
  {
    "vendor": "vllm",
    "name": "로컬 vLLM",
    "displayName": "CEN-35B (사내 서버)",
    "baseUrl": "http://10.10.41.160:8080",
    "apiKey": "1234",
    "models": ["CEN-35B"],
    "defaultModel": "CEN-35B",
    "endpointVersion": "v1"
  },
  {
    "vendor": "openai",
    "name": "OpenAI",
    "apiKey": "${input:chat.lm.secret.openai-key}",
    "models": ["gpt-4o", "gpt-4o-mini"],
    "defaultModel": "gpt-4o"
  },
  {
    "vendor": "anthropic",
    "name": "Anthropic",
    "apiKey": "${input:chat.lm.secret.anthropic-key}",
    "models": ["claude-sonnet-4-5"],
    "defaultModel": "claude-sonnet-4-5"
  }
]
```

**참고**: 
- API 키는 Secret Storage에 저장되고 `${input:chat.lm.secret.xxx}` 형태로 참조됩니다
- `displayName`은 모델 선택 UI에 표시되는 이름입니다

## 디버깅 로그

초기화 과정을 추적하기 위한 로그:

```typescript
// Constructor
this._logService.info('[CustomLM] CustomLanguageModelProviderContribution constructor called');
this._logService.info(`[CustomLM] Current config groups at init: ${existingGroups.length}`);

// Vendor descriptor 등록
this._logService.info(`[CustomLM] _registerVendorDescriptors - already registered: [...], to add: [...]`);

// Vendor provider 등록
this._logService.info(`[CustomLM] Registered provider for vendor '${vendor}'`);
this._logService.info(`[CustomLM] Checking for pre-existing groups for vendor '${vendor}': hasGroups=${hasGroupsForVendor}`);

// Provider invalidate
this._logService.info(`[CustomLM Provider ${this._vendor}] invalidate() called - clearing ${this._modelConfigs.size} cached configs`);

// 모델 정보 제공
this._logService.info(`[CustomLM Provider ${this._vendor}] provideLanguageModelChatInfo called, group: ${options.group}`);
this._logService.info(`[CustomLM Provider ${this._vendor}] Configuration: ${JSON.stringify(configuration)}`);
this._logService.info(`[CustomLM Provider ${this._vendor}] Registering model: ${identifier}`);
```

## 관련 파일

```
src/vs/workbench/contrib/chat/
├── browser/
│   ├── chat.contribution.ts                  # 진입점: import
│   ├── customLanguageModelProviderContribution.ts  # 메인 구현
│   ├── languageModelsConfigurationService.ts       # 설정 파일 관리
│   ├── adapters/
│   │   ├── vllmAdapter.ts                    # vLLM API 구현
│   │   ├── openAIAdapter.ts                  # OpenAI API 구현
│   │   └── anthropicAdapter.ts               # Anthropic API 구현
│   └── chatSetup/
│       └── chatSetupProviders.ts             # SetupAgent (모델 체크)
└── common/
    ├── languageModels.ts                     # ILanguageModelsService 인터페이스
    └── languageModelsConfiguration.ts        # Configuration 인터페이스
```

## 테스트 방법

### 1. 로그 확인
개발자 도구 콘솔에서 다음 로그를 확인:
```
[CustomLM] CustomLanguageModelProviderContribution constructor called
[CustomLM] Registered provider for vendor 'vllm'
[CustomLM Provider vllm] provideLanguageModelChatInfo called
[CustomLM Provider vllm] Registering model: vllm/CEN-35B/CEN-35B
```

### 2. 모델 ID 확인
콘솔에서:
```typescript
// languageModelsService.getLanguageModelIds() 출력 확인
// 예상 결과: ["vllm/CEN-35B/CEN-35B", ...]
```

### 3. Connection 테스트
Settings → Chat Models → Test Connection 버튼

## 문제 해결 체크리스트

- [ ] `InstantiationType.Eager`로 설정되어 있는가?
- [ ] `chatLanguageModels.json` 파일이 존재하고 올바른 형식인가?
- [ ] vLLM 서버가 실행 중이고 접근 가능한가?
- [ ] `baseUrl`이 올바른가?
- [ ] Constructor 로그가 나타나는가?
- [ ] `provideLanguageModelChatInfo` 로그가 나타나는가?
- [ ] 모델 ID가 등록되었는가?

## 성능 고려사항

### Eager vs Delayed

**Eager의 장점**:
- 즉시 모델 등록 → 첫 채팅 요청이 빠름
- 타이밍 이슈 없음

**Eager의 단점**:
- Workbench 시작 시간 약간 증가 (무시할 수준)

**결론**: Custom LM은 핵심 기능이므로 Eager가 적절함

## 향후 개선 사항

1. **Dynamic Provider Loading**: 확장(extension)에서 provider 등록 지원
2. **Model Health Check**: 주기적인 connection 상태 모니터링
3. **Fallback Strategy**: Primary 모델 실패 시 backup 모델 자동 전환
4. **Model Capabilities Detection**: 각 모델의 tool calling, vision 등 기능 자동 감지
5. **Usage Metrics**: 모델별 사용 통계 및 비용 추적

## 결론

Custom Language Model Provider 시스템은 다음과 같은 구조로 동작합니다:

1. **Workbench 시작** → Contribution import → **Eager 서비스 생성**
2. **Vendor descriptors 등록** → JSON schema 정의
3. **Vendor providers 등록** → ILanguageModelChatProvider 구현
4. **Configuration 로드** → `chatLanguageModels.json` 파싱
5. **Group 변경 감지** → Provider invalidate → **모델 등록**
6. **Chat 요청** → Model ID 확인 → Provider의 sendChatRequest 호출

핵심은 **`InstantiationType.Eager`를 사용하여 적시에 provider를 등록**하는 것입니다.
