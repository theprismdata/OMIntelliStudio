# 3번 이슈 근본 원인 분석

## 문제 정의

**3번 이슈**: `CustomLanguageModelProviderContribution`이 인스턴스화되지 않아서 이벤트 리스너가 없음

## 근본 원인 (Root Cause)

### 코드 위치

```typescript
// customLanguageModelProviderContribution.ts Line 465
registerSingleton(
    ICustomLanguageModelProviderService, 
    CustomLanguageModelProviderContribution, 
    InstantiationType.Delayed  // ❌ 여기가 문제!
);
```

### 문제 메커니즘

```
┌─────────────────────────────────────────────────────────────────────┐
│ 1. registerSingleton(..., InstantiationType.Delayed)               │
│    - DI 컨테이너에 서비스 "정의"만 등록                            │
│    - 인스턴스는 생성하지 않음                                       │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 2. Workbench 시작                                                    │
│    - getSingletonServiceDescriptors()로 모든 서비스 정의 수집      │
│    - ServiceCollection에 등록                                       │
│    - InstantiationService 생성                                      │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 3. Delayed 서비스 인스턴스화 조건                                   │
│    누군가 accessor.get(ICustomLanguageModelProviderService) 호출    │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 4. ICustomLanguageModelProviderService를 요청하는 곳:              │
│    ┌─────────────────────────────────────────────────────────────┐ │
│    │ chatModelsWidget.ts Line 664                                │ │
│    │                                                             │ │
│    │ constructor(                                                │ │
│    │   @ICustomLanguageModelProviderService                      │ │
│    │   private readonly customLMProviderService: ...             │ │
│    │ )                                                           │ │
│    └─────────────────────────────────────────────────────────────┘ │
└────────────┬────────────────────────────────────────────────────────┘
             │
             v
┌─────────────────────────────────────────────────────────────────────┐
│ 5. ChatModelsWidget이 인스턴스화되는 시점:                         │
│    ┌─────────────────────────────────────────────────────────────┐ │
│    │ chatManagementEditor.ts Line 64, 288                        │ │
│    │ aiCustomizationManagementEditor.ts Line 582                 │ │
│    │                                                             │ │
│    │ this.modelsWidget = this.instantiationService              │ │
│    │   .createInstance(ChatModelsWidget);                       │ │
│    └─────────────────────────────────────────────────────────────┘ │
│                                                                     │
│    ❌ 이것은 사용자가 Settings → Chat Models 페이지를 열 때만!    │
└─────────────────────────────────────────────────────────────────────┘
```

### 실제 발생 시나리오

```
사용자 행동: Workbench 시작 → 채팅 메시지 입력

┌───────────────────────────────────────────────┐
│ Workbench 시작                                 │
│ - chat.contribution.ts import ✅              │
│ - registerSingleton() 실행 ✅                 │
│   (서비스 정의만 등록, 인스턴스 생성 안함)    │
└───────────────────────────────────────────────┘
                     │
                     v
┌───────────────────────────────────────────────┐
│ 사용자가 Settings 페이지 열지 않음 ❌        │
│ → ChatModelsWidget 인스턴스화 안됨            │
│ → ICustomLanguageModelProviderService 요청 X  │
│ → CustomLanguageModelProviderContribution     │
│   인스턴스화 안됨!                            │
└───────────────────────────────────────────────┘
                     │
                     v
┌───────────────────────────────────────────────┐
│ Constructor 실행 안됨 ❌                      │
│ - _registerVendorDescriptors() 호출 X         │
│ - _registerVendorProviders() 호출 X           │
│ - onDidChangeLanguageModelGroups 리스너 등록 X│
└───────────────────────────────────────────────┘
                     │
                     v
┌───────────────────────────────────────────────┐
│ Provider 없음 → 모델 ID 등록 안됨             │
│ languageModelsService.getLanguageModelIds()   │
│ → [] (빈 배열)                                │
└───────────────────────────────────────────────┘
                     │
                     v
┌───────────────────────────────────────────────┐
│ 사용자 채팅 입력                              │
│ → SetupAgent.doInvoke()                       │
│ → 모델 ID 없음                                │
│ → 30초 대기                                   │
│ → TIMEOUT ❌                                  │
└───────────────────────────────────────────────┘
```

## 정확한 위치

### 3번 이슈 발생 위치

```typescript
// src/vs/platform/instantiation/common/instantiationService.ts
// (DI 컨테이너 내부 로직)

class InstantiationService {
    get(serviceId) {
        // Delayed 서비스는 여기서 처음 요청될 때 인스턴스화
        if (!instance && descriptor.supportsDelayedInstantiation) {
            instance = this._createInstance(descriptor);
        }
        return instance;
    }
}
```

**문제**: `accessor.get(ICustomLanguageModelProviderService)`가 **호출되지 않음**

### 서비스를 요청하는 유일한 곳

```typescript
// src/vs/workbench/contrib/chat/browser/chatManagement/chatModelsWidget.ts
// Line 664

export class ChatModelsWidget extends Disposable {
    constructor(
        @ILanguageModelsService private readonly languageModelsService: ILanguageModelsService,
        @ILanguageModelsConfigurationService private readonly languageModelsConfigService: ILanguageModelsConfigurationService,
        @IHoverService private readonly hoverService: IHoverService,
        @IExtensionService private readonly extensionService: IExtensionService,
        @IContextMenuService private readonly contextMenuService: IContextMenuService,
        @IInstantiationService private readonly instantiationService: IInstantiationService,
        @IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
        @ICommandService private readonly commandService: ICommandService,
        @IEditorProgressService private readonly progressService: IEditorProgressService,
        @IContextKeyService contextKeyService: IContextKeyService,
        @IDialogService private readonly dialogService: IDialogService,
        @ICustomLanguageModelProviderService private readonly customLMProviderService: ICustomLanguageModelProviderService,  // ← 여기서 요청
    ) {
        super();
        // ...
    }
}
```

### ChatModelsWidget이 인스턴스화되는 곳

```typescript
// src/vs/workbench/contrib/chat/browser/chatManagement/chatManagementEditor.ts
// Line 64, 288

class ChatManagementEditor {
    // 사용자가 Settings → Chat Models 페이지를 열 때만 실행됨!
    this.modelsWidget = this.instantiationService.createInstance(ChatModelsWidget);
}
```

**결론**: 사용자가 **Settings → Chat Models 페이지를 먼저 열어야만** `CustomLanguageModelProviderContribution`이 인스턴스화됩니다.

## 순환 문제 (Catch-22)

```
채팅을 사용하려면:
  → 모델이 등록되어야 함
    → Provider가 등록되어야 함
      → CustomLanguageModelProviderContribution이 인스턴스화되어야 함
        → ChatModelsWidget이 인스턴스화되어야 함
          → 사용자가 Settings 페이지를 먼저 열어야 함
            ❌ 하지만 사용자는 Settings 없이 바로 채팅을 시작하려고 함!
```

## 해결 방법 비교

### 방법 1: InstantiationType.Eager (권장)

```typescript
// customLanguageModelProviderContribution.ts Line 465
registerSingleton(
    ICustomLanguageModelProviderService, 
    CustomLanguageModelProviderContribution, 
    InstantiationType.Eager  // ✅
);
```

**장점**:
- Workbench 시작 시 즉시 인스턴스화
- Settings 페이지 방문 불필요
- 사용자가 바로 채팅 가능

**단점**:
- Workbench 시작 시간 약간 증가 (무시 가능)

### 방법 2: Eager Initialization Hook (복잡함)

다른 곳에서 서비스를 명시적으로 요청:

```typescript
// chat.contribution.ts 또는 workbench startup에서
workbenchInstantiationService.invokeFunction(accessor => {
    accessor.get(ICustomLanguageModelProviderService);  // 강제 인스턴스화
});
```

**장점**:
- Delayed로 유지 가능

**단점**:
- 복잡하고 유지보수 어려움
- 다른 곳에서 초기화 코드 필요

## 현재 상태 확인

로그를 보면:
```
[CustomLM] Configured groups: vllm:CEN-35B (models: CEN-35B)  ✅ 설정 로드됨
[CustomLM] check() - available model IDs: (none)              ❌ 모델 등록 안됨
```

**설정 파일은 로드되었지만**:
- `LanguageModelsConfigurationService`가 파일을 읽음 ✅
- `onDidChangeLanguageModelGroups` 이벤트 발생 ✅
- **하지만** 리스너가 없음 ❌
  - `CustomLanguageModelProviderContribution`이 인스턴스화 안됨
  - Constructor에서 리스너 등록하는 코드가 실행 안됨

## 타임라인 분석

```
T+0ms    Workbench 시작
T+100ms  chat.contribution.ts import
T+110ms  registerSingleton() 실행 (정의만 등록, 인스턴스 X)
T+500ms  LanguageModelsConfigurationService 초기화
T+550ms  chatLanguageModels.json 파일 읽기 ✅
T+560ms  onDidChangeLanguageModelGroups 이벤트 발생 ✅
         ❌ 하지만 리스너 없음!
         
T+5000ms 사용자가 채팅 입력
         → SetupAgent.doInvoke()
         → languageModelsService.getLanguageModelIds()
         → [] (빈 배열)
         → 30초 대기 시작
         
T+35000ms TIMEOUT!
```

**만약 사용자가 Settings를 먼저 열었다면:**

```
T+3000ms 사용자가 Settings → Chat Models 클릭
T+3010ms ChatManagementEditor 인스턴스화
T+3020ms ChatModelsWidget 인스턴스화
T+3030ms DI: accessor.get(ICustomLanguageModelProviderService)
T+3040ms CustomLanguageModelProviderContribution 인스턴스화! ✅
T+3050ms Constructor 실행
         - _registerVendorDescriptors() ✅
         - _registerVendorProviders() ✅
         - onDidChangeLanguageModelGroups 리스너 등록 ✅
T+3060ms Provider.invalidate() 호출
T+3070ms provideLanguageModelChatInfo() 호출
T+3080ms 모델 ID 등록: "vllm/CEN/CEN-35" ✅

T+5000ms 사용자가 채팅 입력
         → 모델 ID 발견! ✅
         → 즉시 LLM 호출 ✅
```

## 결론

**3번 이슈가 벌어지는 정확한 위치**:

```
파일: src/vs/workbench/contrib/chat/browser/customLanguageModelProviderContribution.ts
라인: 465
코드: InstantiationType.Delayed

원인: 
- Delayed 서비스는 "사용될 때까지" 인스턴스화되지 않음
- 이 서비스를 사용하는 곳 = ChatModelsWidget (Settings 페이지)
- 사용자가 Settings를 열지 않으면 → 서비스 인스턴스화 안됨
- Constructor 실행 안됨 → Provider 등록 안됨 → 모델 등록 안됨
```

**해결**:

```typescript
// Line 465를 다음과 같이 변경:
registerSingleton(
    ICustomLanguageModelProviderService, 
    CustomLanguageModelProviderContribution, 
    InstantiationType.Eager  // Delayed → Eager
);
```

**효과**:
- Workbench 시작 시 즉시 인스턴스화
- Settings 방문 불필요
- 채팅 즉시 사용 가능
