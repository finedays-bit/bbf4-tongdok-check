# BBF 4기 성경통독 인증 확인표

BBF 4기 성경통독 1~11조(조번 40401~40411)의 조원 이름 입력과 1~150회차 인증 체크를 위한 정적 웹페이지입니다.
설치나 로그인 없이 브라우저에서 바로 열어 쓸 수 있으며, 파트장용 **대시보드**(전체 요약·조별 집계·미완료/밀린 명단·JSON 합치기)가 포함되어 있습니다.

## 사용 방법 (조장·조원)

- 화면 상단의 조 번호(1조~11조)를 눌러 조를 바꿀 수 있습니다.
- 주소 뒤에 `?g=1` ~ `?g=11`을 붙이면 해당 조로 바로 열립니다.
  예: `https://finedays-bit.github.io/bbf4-tongdok-check/?g=3` (3조, 조번 40403)
- 조원 이름을 누르면 이름을 입력할 수 있고, 회차별 인증 여부를 체크합니다.
- 입력한 내용은 서버로 전송되지 않으며, 각 기기의 브라우저 저장소(localStorage)에 자동 저장됩니다.
- 엑셀(CSV) 저장 버튼으로 인증 현황을 CSV 파일로 내려받을 수 있습니다.

## 파트장 대시보드

- 탭의 `대시보드`를 누르거나 `?view=dashboard` / `?g=all` 주소로 바로 열 수 있습니다.
- **기준 설정**: 기준 회차(1~150)를 직접 고르거나, 통독 시작일을 넣으면 오늘 날짜 기준으로 기준 회차를 자동 계산합니다.
- **전체 요약**: 1~11조 220명 중 기준 회차 완료 수, 누적 인증률, 1일 이상 밀린 인원 수.
- **조별 체크 집계**: 1조~11조의 기준 회차 완료/미완료, 완료율 막대, 밀린 인원. 조를 누르면 그 조의 회차별 화면으로 이동합니다.
- **미완료·밀린 조번 명단**: 조 필터·상태 필터(밀린 사람만 / 기준 회차 미완료 / 전체)·정렬(밀린 일수 많은순 / 조번순).
  밀린 일수 = 기준 회차 − 누적 완료 회차(최소 0). 1~2일은 주황, 3일 이상은 빨강, 0일은 초록 `완료!` 배지로 표시합니다.
- **조별 데이터 합치기**: 각 조장이 `내 조 데이터 내보내기(JSON)`로 내보낸 파일을 파트장이 `조별 데이터 합치기(JSON)`로 불러와 총 집계에 반영합니다.
  실시간 자동 동기화는 서버/구글시트 연동 시 가능하며, 현재는 이 브라우저 저장 + JSON 파일 합치기만 지원합니다.

## 링크

- 기본: https://finedays-bit.github.io/bbf4-tongdok-check/
- 파트장 대시보드: https://finedays-bit.github.io/bbf4-tongdok-check/?view=dashboard
- 1조: https://finedays-bit.github.io/bbf4-tongdok-check/?g=1
- 2조: https://finedays-bit.github.io/bbf4-tongdok-check/?g=2
- 3조: https://finedays-bit.github.io/bbf4-tongdok-check/?g=3
- 4조: https://finedays-bit.github.io/bbf4-tongdok-check/?g=4
- 5조: https://finedays-bit.github.io/bbf4-tongdok-check/?g=5
- 6조: https://finedays-bit.github.io/bbf4-tongdok-check/?g=6
- 7조: https://finedays-bit.github.io/bbf4-tongdok-check/?g=7
- 8조: https://finedays-bit.github.io/bbf4-tongdok-check/?g=8
- 9조: https://finedays-bit.github.io/bbf4-tongdok-check/?g=9
- 10조: https://finedays-bit.github.io/bbf4-tongdok-check/?g=10
- 11조: https://finedays-bit.github.io/bbf4-tongdok-check/?g=11

## 개인정보

이 페이지에는 실명, 전화번호, 이메일 등 개인정보가 들어 있지 않습니다. 조원 이름은 사용자가 직접 입력하며, 입력값은 그 기기의 브라우저에만 저장됩니다.
