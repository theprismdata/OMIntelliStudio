# UI → LLM 메시지 전송 흐름 및 문제 진단

## 정상 흐름 (Expected Flow)

```
┌─────────────────────────────────────────────────────────────────────┐
│ 1. Workbench 시작                                                    │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 2. chat.contribution.ts 로드                                         │
│    import './customLanguageModelProviderContribution.js'            │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 3. Service 등록 (서비스 정의)                                        │
│    registerSingleton(                                               │
│      ICustomLanguageModelProviderService,                           │
│      CustomLanguageModelProviderContribution,                       │
│      InstantiationType.Eager  ← 중요!                               │
│    )                                                                 │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 4. DI 컨테이너가 Eager 서비스를 즉시 인스턴스화                      │
│    new CustomLanguageModelProviderContribution(...)                 │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 5. Constructor 실행                                                  │
│    a. _registerVendorDescriptors()                                  │
│       → openai, anthropic, sonnet, vllm schema 등록                 │
│    b. _registerVendorProviders()                                    │
│       → CustomVendorProvider 생성 및 등록                           │
│       → languageModelsService.registerLanguageModelProvider()       │
│    c. onDidChangeLanguageModelGroups 이벤트 리스너 등록             │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 6. LanguageModelsConfigurationService 초기화                        │
│    - chatLanguageModels.json 파일 로드                              │
│    - 파일에 groups가 있으면 onDidChangeLanguageModelGroups 발생    │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 7. _onGroupsChanged() 호출                                          │
│    provider.invalidate()                                            │
│    → _onDidChange.fire()                                            │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 8. ILanguageModelsService가 provider에게 모델 정보 요청             │
│    provider.provideLanguageModelChatInfo(options)                   │
│    - options.group = "CEN-35B"                                      │
│    - options.configuration = { baseUrl, apiKey, models, ... }      │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 9. Provider가 모델 ID 반환                                          │
│    return [{                                                        │
│      identifier: "vllm/CEN-35B/CEN-35B",                           │
│      metadata: { name, vendor, capabilities, ... }                 │
│    }]                                                               │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 10. 모델이 languageModelsService에 등록됨                          │
│     getLanguageModelIds() → ["vllm/CEN-35B/CEN-35B"]               │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ ✅ 준비 완료: 사용자가 채팅을 시작할 수 있음                        │
└─────────────────────────────────────────────────────────────────────┘


┌═════════════════════════════════════════════════════════════════════┐
║                     사용자 채팅 요청 흐름                            ║
└═════════════════════════════════════════════════════════════════════┘

┌─────────────────────────────────────────────────────────────────────┐
│ 1. 사용자가 채팅 입력창에 메시지 입력 후 전송                       │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 2. ChatWidget → IChatService.sendRequest()                         │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 3. SetupAgent.invoke(request)                                       │
│    - request.message: 사용자 입력 메시지                            │
│    - request.userSelectedModelId: undefined (자동 선택)            │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 4. SetupAgent.doInvoke()                                            │
│    Line 275-286: 모델 ID 자동 검색 시도                            │
│    const customModelId = languageModelsService                      │
│      .getLanguageModelIds()  ← 여기서 모델 ID 조회!                │
│      .find(id => ...)                                               │
└────────────┬────────────────────────────────────────────────────────┘
             │
             ├─ customModelId 발견 시 (정상) ─┐
             │                                 v
             │              ┌─────────────────────────────────────────┐
             │              │ doInvokeWithoutSetup()                  │
             │              │ → 즉시 LLM 호출                         │
             │              └─────────────────────────────────────────┘
             │
             └─ customModelId 없음 (현재 문제) ─┐
                                                v
             ┌─────────────────────────────────────────────────────────┐
             │ Line 290-354: 대기 및 타임아웃 로직                     │
             │                                                         │
             │ 1. configuredGroups.length > 0 체크                    │
             │    → chatLanguageModels.json에 설정이 있는지 확인      │
             │    ✅ vllm:CEN-35B 설정 있음                           │
             │                                                         │
             │ 2. check() 함수 정의 (line 301-313)                   │
             │    → languageModelsService.getLanguageModelIds()       │
             │    ❌ 빈 배열 반환: (none)                             │
             │                                                         │
             │ 3. onDidChangeLanguageModels 이벤트 리스너 등록        │
             │    → 모델이 등록되면 이벤트 발생할 것을 기대           │
             │    ❌ 이벤트가 발생하지 않음 (provider 등록 안됨)      │
             │                                                         │
             │ 4. 30초 타임아웃 (line 334)                            │
             │    ❌ TIMEOUT - no custom model resolved                │
             │                                                         │
             │ 5. 에러 메시지 표시 (line 349-352)                     │
             │    "Language models did not load in time..."           │
             └─────────────────────────────────────────────────────────┘
```

## 현재 문제 흐름 (Current Issue)

```
┌─────────────────────────────────────────────────────────────────────┐
│ 1. Workbench 시작                                                    │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 2. chat.contribution.ts 로드                                         │
│    import './customLanguageModelProviderContribution.js'            │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 3. Service 등록 (서비스 정의)                                        │
│    registerSingleton(                                               │
│      ICustomLanguageModelProviderService,                           │
│      CustomLanguageModelProviderContribution,                       │
│      InstantiationType.Delayed  ← ❌ 문제!                          │
│    )                                                                 │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 4. ❌ DI 컨테이너가 Delayed 서비스를 인스턴스화하지 않음            │
│    → Constructor가 실행되지 않음!                                   │
│    → Provider가 등록되지 않음!                                      │
│    → 모델 ID가 등록되지 않음!                                       │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 5. LanguageModelsConfigurationService만 초기화                      │
│    - chatLanguageModels.json 파일 로드                              │
│    - groups 있음: vllm:CEN-35B                                      │
│    - onDidChangeLanguageModelGroups 이벤트 발생                     │
│    ❌ 하지만 리스너 없음 (CustomLanguageModelProvider 없음)        │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ ❌ 모델 등록 과정 전체가 건너뛰어짐                                 │
│    languageModelsService.getLanguageModelIds() = []                 │
└─────────────────────────────────────────────────────────────────────┘


┌─────────────────────────────────────────────────────────────────────┐
│ 사용자가 채팅 메시지 입력                                           │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ SetupAgent.doInvoke()                                               │
│ Line 276: languageModelsService.getLanguageModelIds()              │
│ ❌ 반환: [] (빈 배열)                                               │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ Line 290: configuredGroups.length > 0                              │
│ ✅ true (chatLanguageModels.json에 설정 있음)                      │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ Line 292-293: 로그 출력                                             │
│ [CustomLM] doInvoke: custom provider groups configured (1)...      │
│ [CustomLM] Configured groups: vllm:CEN-35B (models: CEN-35B)       │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ Line 301-313: check() 함수 실행                                     │
│ const ids = languageModelsService.getLanguageModelIds()            │
│ ❌ ids = []                                                         │
│ Line 303: 로그 출력                                                 │
│ [CustomLM] check() - available model IDs: (none)                   │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ Line 322: onDidChangeLanguageModels 이벤트 리스너 등록             │
│ ❌ 이벤트가 발생하지 않음                                           │
│    (provider가 등록되지 않았으므로 모델이 추가될 수 없음)          │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ Line 334: timeout(30000) - 30초 대기                               │
│ ❌ 30초 후 타임아웃                                                 │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ Line 336-337: 에러 로그                                             │
│ [CustomLM] TIMEOUT after 30006ms - no custom model resolved        │
│ [CustomLM] Final model IDs: (none)                                 │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ Line 349-352: 사용자에게 에러 메시지 표시                          │
│ ⚠️ "Language models did not load in time.                          │
│     Check your provider settings and try again."                   │
└─────────────────────────────────────────────────────────────────────┘
```

## 문제의 근본 원인

### ❌ 현재 상태 (문제 있음)

```typescript
// customLanguageModelProviderContribution.ts Line 465
registerSingleton(
    ICustomLanguageModelProviderService, 
    CustomLanguageModelProviderContribution, 
    InstantiationType.Delayed  // ❌ 문제!
);
```

**문제점:**
1. `InstantiationType.Delayed`는 서비스가 **명시적으로 요청될 때까지** 인스턴스를 생성하지 않습니다
2. `ICustomLanguageModelProviderService`를 직접 요청하는 코드가 없습니다
3. 따라서:
   - Constructor가 실행되지 않음
   - `_registerVendorDescriptors()` 호출 안됨
   - `_registerVendorProviders()` 호출 안됨
   - Provider 등록 안됨
   - 모델 ID 등록 안됨

### ✅ 해결 방법

```typescript
// customLanguageModelProviderContribution.ts Line 465
registerSingleton(
    ICustomLanguageModelProviderService, 
    CustomLanguageModelProviderContribution, 
    InstantiationType.Eager  // ✅ 해결!
);
```

**효과:**
1. Workbench 시작 시 DI 컨테이너가 즉시 서비스 인스턴스 생성
2. Constructor 실행 → Provider 등록 → 모델 등록
3. 사용자가 채팅 요청 시 모델 ID 즉시 발견
4. 30초 대기 없이 즉시 LLM 호출

## 핵심 코드 위치

### 1. SetupAgent.doInvoke() - 모델 검색
```typescript
// chatSetupProviders.ts Line 275-286
if (!request.userSelectedModelId) {
    const customModelId = languageModelsService.getLanguageModelIds().find(id => {
        const m = languageModelsService.lookupLanguageModel(id);
        return m && ExtensionIdentifier.equals(m.extension, 'vscode.custom-language-models') && m.isUserSelectable;
    });
    if (customModelId) {
        // ✅ 모델 발견 → 즉시 LLM 호출
        return this.doInvokeWithoutSetup(...);
    }
}

// ❌ 모델 없음 → 대기 로직으로 진행
```

### 2. 대기 및 타임아웃 로직
```typescript
// chatSetupProviders.ts Line 290-354
const configuredGroups = languageModelsConfigurationService.getLanguageModelsProviderGroups();
if (configuredGroups.length > 0) {
    // ✅ 설정은 있음
    this.logService.warn(`[CustomLM] doInvoke: custom provider groups configured...`);
    
    const check = () => {
        const ids = languageModelsService.getLanguageModelIds();
        // ❌ 여기서 빈 배열 반환
        this.logService.info(`[CustomLM] check() - available model IDs: ${ids.length > 0 ? ids.join(', ') : '(none)'}`);
        return ids.find(id => ...);
    };
    
    // ❌ 이벤트가 발생하지 않음 (provider 없음)
    languageModelsService.onDidChangeLanguageModels(() => { ... });
    
    // ❌ 30초 후 타임아웃
    timeout(30000).then(() => {
        this.logService.error(`[CustomLM] TIMEOUT after ${elapsed}ms`);
    });
}
```

### 3. CustomLanguageModelProviderContribution Constructor
```typescript
// customLanguageModelProviderContribution.ts Line 309-330
constructor(...) {
    super();
    
    // ❌ Delayed 모드에서는 이 코드가 실행되지 않음!
    this._logService.info('[CustomLM] CustomLanguageModelProviderContribution constructor called');
    
    const existingGroups = this._languageModelsConfigurationService.getLanguageModelsProviderGroups();
    this._logService.info(`[CustomLM] Current config groups at init: ${existingGroups.length}`);
    
    this._registerVendorDescriptors();  // ❌ 실행 안됨
    this._registerVendorProviders();    // ❌ 실행 안됨
    
    this._register(
        this._languageModelsConfigurationService.onDidChangeLanguageModelGroups(
            changedGroups => this._onGroupsChanged(changedGroups)  // ❌ 리스너 등록 안됨
        )
    );
}
```

## 로그 분석

### 현재 보이는 로그 (문제 있는 상태)
```
[CustomLM] doInvoke: custom provider groups configured (1), waiting for models to resolve...
[CustomLM] Configured groups: vllm:CEN-35B (models: CEN-35B)
[CustomLM] check() - available model IDs: (none)
[CustomLM] No model found immediately, listening for onDidChangeLanguageModels (30s timeout)...
[CustomLM] TIMEOUT after 30006ms - no custom model resolved
[CustomLM] Final model IDs: (none)
```

### 보이지 않는 로그 (실행되지 않은 코드)
```
❌ [CustomLM] CustomLanguageModelProviderContribution constructor called
❌ [CustomLM] Current config groups at init: ...
❌ [CustomLM] _registerVendorDescriptors - already registered: ..., to add: ...
❌ [CustomLM] Registered provider for vendor 'vllm'
❌ [CustomLM] Checking for pre-existing groups for vendor 'vllm': ...
❌ [CustomLM Provider vllm] invalidate() called
❌ [CustomLM Provider vllm] provideLanguageModelChatInfo called
❌ [CustomLM Provider vllm] Registering model: vllm/CEN-35B/CEN-35B
```

### Eager 변경 후 기대되는 로그
```
✅ [CustomLM] CustomLanguageModelProviderContribution constructor called
✅ [CustomLM] Current config groups at init: 1
✅ [CustomLM] _registerVendorDescriptors - already registered: [], to add: [openai, anthropic, sonnet, vllm]
✅ [CustomLM] Registered vendor descriptors: openai, anthropic, sonnet, vllm
✅ [CustomLM] Registered provider for vendor 'vllm'
✅ [CustomLM] Checking for pre-existing groups for vendor 'vllm': hasGroups=true, totalGroups=1
✅ [CustomLM] Pre-existing groups for vendor 'vllm', triggering initial resolution
✅ [CustomLM Provider vllm] invalidate() called - clearing 0 cached configs and firing onDidChange event
✅ [CustomLM Provider vllm] provideLanguageModelChatInfo called, group: CEN-35B
✅ [CustomLM Provider vllm] Configuration: {"displayName":"...","baseUrl":"http://10.10.41.160:8080","apiKey":"1234","models":["CEN-35B"],"defaultModel":"CEN-35B","endpointVersion":"v1"}
✅ [CustomLM Provider vllm] Valid config - baseUrl: http://10.10.41.160:8080, models: CEN-35B, endpointVersion: v1
✅ [CustomLM Provider vllm] Registering model: vllm/CEN-35B/CEN-35B
✅ [CustomLM] CustomLanguageModelProviderContribution initialization complete

// 사용자가 채팅 입력 후:
✅ [CustomLM] Model resolved immediately: vllm/CEN-35B/CEN-35B
✅ (즉시 LLM 호출 시작)
```

## 해결 단계

### 1. 코드 수정
```typescript
// src/vs/workbench/contrib/chat/browser/customLanguageModelProviderContribution.ts
// Line 465 변경:
registerSingleton(
    ICustomLanguageModelProviderService, 
    CustomLanguageModelProviderContribution, 
    InstantiationType.Eager  // Delayed → Eager
);
```

### 2. 컴파일
```bash
npm run compile
```

### 3. 애플리케이션 재시작
```bash
.\scripts\code.bat
```

### 4. 로그 확인
개발자 도구 콘솔에서 다음 로그 확인:
- ✅ `[CustomLM] CustomLanguageModelProviderContribution constructor called`
- ✅ `[CustomLM] Registered provider for vendor 'vllm'`
- ✅ `[CustomLM Provider vllm] Registering model: vllm/CEN-35B/CEN-35B`

### 5. 채팅 테스트
- 채팅 입력창에 메시지 입력
- ✅ 즉시 응답 시작 (30초 대기 없음)

## 요약

**문제**: UI에서 메시지 → LLM 전송 과정에서 어디가 문제?

**답**: **모델 등록 단계**가 완전히 건너뛰어짐

**원인**: `InstantiationType.Delayed` → Service 인스턴스가 생성되지 않음

**증상**:
1. Provider 등록 안됨
2. 모델 ID 등록 안됨 (`getLanguageModelIds()` = `[]`)
3. 30초 대기 후 타임아웃
4. 채팅 불가능

**해결**: `InstantiationType.Eager`로 변경 → 즉시 서비스 생성 → Provider 등록 → 모델 등록 → 정상 작동

**핵심 파일**: `customLanguageModelProviderContribution.ts` Line 465
