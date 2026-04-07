# IntelliStudio Context (CEN)

## 프로젝트 개요

**IntelliStudio** 는 VS Code(Code - OSS) 를 기반으로 한 AI 코딩 어시스턴트 IDE 입니다. Microsoft 의 VS Code 를 포크하여 개발되었으며, 로컬 vLLM 서버와 연동하여 **완전 오프라인** 환경에서 AI 코딩 보조 기능을 제공합니다.

### 핵심 특징

- **오프라인 AI 코딩**: 로컬 vLLM 서버와 연동하여 데이터 외부 유출 없이 AI 코드 생성, 설명, 리팩토링 기능 사용
- **멀티 모델 지원**: vLLM, Anthropic Claude, OpenAI GPT 등 다양한 LLM 연동
- **VS Code 호환성**: 기존 VS Code 확장 및 생태계와의 완벽한 호환성
- **사내 배포 가능**: 온프레미스 환경에서 완전한 데이터 격리 제공

### 기술 스택

| 구분 | 기술 |
|------|------|
| **기반** | Visual Studio Code (Code - OSS) 1.112.0 |
| **프론트엔드** | Electron, TypeScript, React |
| **백엔드** | Node.js 22+, TypeScript |
| **AI 엔진** | vLLM (로컬 서버) |
| **패키지 관리** | npm |

---

## 빌드 및 실행

### 개발 환경 준비

#### Windows

```powershell
# Node.js 22.22.0 이상 설치 (https://nodejs.org/)
# Git 설치

# 필수: Visual Studio 2022 BuildTools + Spectre 라이브러리
winget install --id Microsoft.VisualStudio.2022.BuildTools -e --source winget `
  --override "--add Microsoft.VisualStudio.Component.Windows11SDK.22621 `
  --add Microsoft.VisualStudio.Workload.VCTools `
  --add Microsoft.VisualStudio.Component.VC.Runtimes.x86.x64.Spectre `
  --add Microsoft.VisualStudio.Component.VC.ATL.Spectre"

# (선택) INNO Setup 6 - EXE 인스톨러 생성 시 필요
winget install --id JRSoftware.InnoSetup
```

#### macOS

```bash
# Command Line Tools 설치
xcode-select --install

# Xcode 설치 후 개발자 경로 설정
sudo xcode-select -s /Applications/Xcode.app/Contents/Developer

# Node.js 22.22.0 이상 설치 (nvm 권장)
nvm install 22
nvm use 22
```

### 의존성 설치 및 컴파일

```bash
# 1. 의존성 설치 (인터넷 필요)
npm install

# 2. TypeScript 컴파일
npm run compile
```

> **참고**: Windows 에서 `npm install` 시 `.npmrc` 파일에 `msvs_version="2022"`가 설정되어 있어야 VS2022 BuildTools 가 자동 선택됩니다.

### 개발 모드 실행

#### Windows

```powershell
.\scripts\code.bat
```

#### macOS / Linux

```bash
./scripts/code.sh
```

### 감시 모드 (Auto-watch)

소스 수정 시 자동으로 컴파일되며, 별도의 터미널에서 앱을 실행합니다.

**터미널 1 (감시 빌드):**
```bash
npm run watch
```

**터미널 2 (앱 실행):**
```powershell
# Windows
.\scripts\code.bat

# macOS/Linux
./scripts/code.sh
```

---

## 배포 패키징

### Windows - 포터블 앱

```powershell
# x64 (Intel/AMD)
npm run gulp vscode-win32-x64

# ARM64 (Surface 등)
npm run gulp vscode-win32-arm64
```

**결과물**: 저장소 루트의 부모 폴더에 `VSCode-win32-x64/` 폴더 생성

### Windows - EXE 인스톨러

```powershell
# 시스템 설치 (관리자 권한 필요)
npm run gulp vscode-win32-x64-system-setup

# 사용자 설치
npm run gulp vscode-win32-x64-user-setup

# ARM64
npm run gulp vscode-win32-arm64-system-setup
npm run gulp vscode-win32-arm64-user-setup
```

**결과물**: `.build\win32-x64\system-setup\VSCodeSetup.exe`

### macOS - .app 패키지

```bash
# Apple Silicon (M1/M2/M3/M4)
npm run gulp vscode-darwin-arm64

# Intel Mac
npm run gulp vscode-darwin-x64
```

> **사전 조건**: `resources/darwin/code.car` 파일 존재 필요 (섹션 1-2 의 code.car 생성 단계 참조)

**결과물**: `../VSCode-darwin-arm64/IntelliStudio.app`

---

## LLM 모델 설정

앱 실행 후 AI 모델을 설정하려면 설정 파일을 편집합니다.

### 설정 파일 위치

| 실행 방식 | 경로 |
|----------|------|
| 개발 모드 (Windows) | `%APPDATA%\code-oss-dev\User\chatLanguageModels.json` |
| 개발 모드 (macOS) | `~/Library/Application Support/code-oss-dev/User/chatLanguageModels.json` |
| 패키징 앱 (Windows) | `%APPDATA%\IntelliStudio\User\chatLanguageModels.json` |
| 패키징 앱 (macOS) | `~/Library/Application Support/IntelliStudio/User/chatLanguageModels.json` |

### 설정 예시

```json
[
  {
    "vendor": "vllm",
    "name": "로컬 Qwen",
    "baseUrl": "http://localhost:10002",
    "models": ["Qwen3.5-35B-A3B-AWQ-4bit"],
    "defaultModel": "Qwen3.5-35B-A3B-AWQ-4bit",
    "endpointVersion": "v1"
  },
  {
    "vendor": "anthropic",
    "name": "Anthropic",
    "apiKey": "sk-ant-...",
    "models": ["claude-sonnet-4-6"],
    "defaultModel": "claude-sonnet-4-6"
  }
]
```

> **API 키**: UI 에서 입력하면 시크릿 스토어에 저장되며, 설정 파일에는 `"${input:chat.lm.secret.xxxxx}"` 형태로 참조됩니다.

---

## 개발 컨벤션

### 코드 스타일

- **언어**: TypeScript (주 언어), JavaScript (일부 스크립트)
- **형식**: Prettier, ESLint 자동 적용
- **코드 컨벤션**: VS Code 의 [Coding Guidelines](https://github.com/microsoft/vscode/wiki/Coding-Guidelines) 참조

### 테스트 실행

```bash
# Node 단위 테스트
npm run test-node

# 브라우저 단위 테스트 (Playwright 필요)
npm run test-browser

# 익스텐션 테스트
npm run test-extension

# 스모크 테스트 (E2E)
npm run smoketest
```

### 코드 품질 검사

```bash
# ESLint
npm run eslint

# 스타일 검사
npm run stylelint

# 순환 의존성 검사
npm run check-cyclic-dependencies
```

### Git Hook

```bash
# pre-commit 훅 - 위생 검사
npm run precommit
```

---

## 프로젝트 구조

```
IntelliStudio/
├── .devcontainer/          # 개발 컨테이너 설정
├── .vscode/               # VS Code 설정
├── extensions/            # 내장 익스텐션 목록
├── resources/             # 아이콘 및 미디어 리소스
├── scripts/               # 빌드/실행 스크립트
├── src/                   # 소스 코드
│   ├── typings/           # 타입 정의
│   └── vs/               # 메인 소스 코드
├── test/                  # 테스트 코드
├── out/                   # 컴파일된 출력물
├── .build/               # 빌드 생성물
├── package.json          # 프로젝트 설정
├── product.json          # 제품 정보 (이름, ID 등)
└── CEN.md               # 이 문서
```

---

## 문제 해결

| 증상 | 해결 방법 |
|------|----------|
| `npm install` 시 MSB8040 Spectre 오류 | VS2022 BuildTools + Spectre 컴포넌트 설치 (참고: `--add Microsoft.VisualStudio.Component.VC.Runtimes.x86.x64.Spectre`) |
| `npm install` 시 ENOTEMPTY 오류 | `rmdir /s /q node_modules` 후 재실행 |
| `npm install` 시 Node.js 버전 오류 | `.nvmrc` 확인 후 해당 버전 설치 (현재 22.22.0) |
| `actool` 을 찾을 수 없음 (macOS) | `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer` 실행 |
| `code.car` 관련 gulp 오류 (macOS) | `resources/darwin/code.icns` 에서 PNG 추출 후 `xcrun actool` 로 컴파일 |

---

## 관련 리소스

- **공식 문서**: https://code.visualstudio.com/docs
- **코드 저장소**: https://github.com/microsoft/vscode
- **문제 보고**: https://github.com/microsoft/vscode/issues
- **피드백 채널**: https://github.com/microsoft/vscode/wiki/Feedback-Channels

---

## 라이선스

MIT License (Microsoft Corporation)
