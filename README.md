# IntelliStudio

IntelliStudio는 Code - OSS(VS Code 오픈소스) 기반의 AI 코딩 어시스턴트 IDE입니다.

이 저장소는 IntelliStudio 제품 브랜딩과 AI 통합 기능(vLLM/OpenAI/Anthropic, Tool Calling, 오프라인 배포)을 포함한 포크 코드베이스를 제공합니다.

## 문서 안내

- 상세 빌드/실행/배포 가이드(한글): [README_kr.md](README_kr.md)
- 기여 가이드: [CONTRIBUTING.md](CONTRIBUTING.md)
- 보안 정책: [SECURITY.md](SECURITY.md)

## LLM 모델 설정 파일 경로

- macOS (개발 모드): `~/Library/Application Support/code-oss-dev/User/chatLanguageModels.json`
- macOS (패키징 앱): `~/Library/Application Support/IntelliStudio/User/chatLanguageModels.json`
- Windows (개발 모드): `%APPDATA%\\code-oss-dev\\User\\chatLanguageModels.json`
- Windows (패키징 앱): `%APPDATA%\\IntelliStudio\\User\\chatLanguageModels.json`

## OpenAI 모델 사용 시 주의

- 모델 ID는 `/v1/models`에서 조회되는 **정확한 문자열**을 사용해야 합니다.
- 대문자/소문자까지 일치해야 하며, 일반적으로 소문자 ID를 사용합니다.
  - 예: `gpt-5.2-codex` (O), `GPT-5.2-Codex` (X)

IntelliStudio OpenAI 어댑터 라우팅 규칙:

- `gpt-5*` 또는 `*codex*` 모델: `v1/responses`
- 그 외 모델: `v1/chat/completions`

## 라이선스

Copyright (c) Microsoft Corporation. All rights reserved.

Licensed under the [MIT](LICENSE.txt) license.
