# 현장 내역 (도급내역서 · 환경관리)

현장에서 쓰는 도급내역서·실행예산·환경관리 웹사이트입니다.

- 주소: https://dogeup.jh-lee-cc2.workers.dev
- 처음 접속한 사람이 **총괄관리자**가 되고, 이후 사람은 **회원가입 → 관리자 승인** 후 사용합니다.
- 화면: `public/index.html` · 서버: `src/worker.js` · 저장소: Cloudflare D1 (`dogeup-db`, 바인딩 `DB`)
- 이 저장소에 올리면 Cloudflare가 자동으로 배포합니다.

`src/seed.json` 은 claude.ai 시제품에서 옮겨 온 첫 자료입니다. 첫 설정 때 한 번만 들어갑니다.
