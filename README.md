<div align="center">

# travel-route-repair

**LLM이 생성한 여행 일정에서 동선 제약 위반을 탐지하고 보정하는 규칙 기반 후처리 모듈**

[![CI](https://github.com/kxngv1n/travel-route-repair/actions/workflows/ci.yml/badge.svg)](https://github.com/kxngv1n/travel-route-repair/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-%E2%89%A522.18-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Runtime dependencies](https://img.shields.io/badge/runtime%20deps-0-brightgreen)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

</div>

<p align="center"><img src="docs/img/tokyo-before-after.svg" alt="도쿄 하루 일정의 보정 전후 비교" width="100%"></p>
<p align="center"><sub>[그림 1] 도쿄 하루 일정의 보정 전후. 장소 9곳 중 제약을 위반한 4곳이 제거되고, 도쿄 내 이동 거리는 35.9km에서 6.7km로 줄었다.</sub></p>

## 초록

대규모 언어 모델(LLM)은 여행지 후보를 제안하는 데 유용하지만, 장소 간 거리와 방문 순서에 관한 제약은 일관되게 지키지 못한다. 하루 일정을 한 권역으로 제한하도록 프롬프트에 명시해도 권역 이탈, 식사 장소로의 장거리 우회, 좌표 오류, 되돌아가기가 반복해서 나타났다.

이 저장소는 좌표 보강 직후, 유료 경로 API를 호출하기 전에 실행하는 결정론적 보정 모듈을 제공한다. `repairDay()`는 다섯 가지 규칙으로 위반 장소를 제거하면서 사유와 거리를 기록하고, `validateDay()`는 같은 임계값으로 남은 위반을 보고한다. 결함을 주입한 합성 일정 20,000건에서 결함 유형별 재현율은 98.4–100%, 정상 장소의 오제거율은 0.3%였다. 2026년 실서비스에 적용한 뒤에는 반복 검증에서 과이동과 되돌아가기 위반이 0건으로 줄었고, 경로 API 호출은 약 26% 감소했다.

<details>
<summary><b>Abstract (English)</b></summary>

Large language models propose plausible places for a trip but do not reliably respect distance and ordering constraints. This repository provides a deterministic post-processing module that runs after geocoding and before any paid routing call. `repairDay()` removes stops that violate five geographic rules and records the reason and distance of each removal; `validateDay()` reports the remaining violations with the same thresholds. On 20,000 synthetic itineraries with injected defects, recall by defect type was 98.4–100%, and 0.3% of valid stops were removed by mistake. After deployment in a live service in 2026, long-leg and backtracking violations fell to zero in repeated quality checks, and routing API calls decreased by about 26%.

</details>

### 주요 결과

| 지표 | 결과 | 측정 조건 |
|---|---:|---|
| 결함 재현율 | 98.4–100% | 합성 일정 20,000건, 결함 4종 |
| 정상 장소 오제거율 | 0.3% | 119,893곳 중 342곳 |
| 검증기가 보고한 위반 | 36,421 → 5건 | 같은 실험의 보정 전후 |
| 경로 API 호출 | 약 26% 감소 | 실서비스에 저장된 일정 666구간 |
| 품질 기준 반복 검증 | 10회 중 10회 통과 | 실서비스, 도쿄 4박 5일 일정 |

## 1. 배경과 문제 정의

LLM 에이전트의 계획 능력을 평가한 TravelPlanner 벤치마크에서는 GPT-4의 성공률도 0.6%에 그쳤다 [1]. 실서비스에서도 같은 문제가 나타났다. 거리 규칙을 프롬프트에 적어도 일정 몇 개마다 한 번꼴로 위반이 발생했고, 같은 입력에서도 결과가 달라졌다. 이에 장소 선택은 LLM에 맡기고, 어겨서는 안 되는 지리적 제약은 코드로 강제하도록 역할을 나누었다([결정 기록 0001](docs/decisions/0001-code-enforces-llm-chooses.md)).

입력은 방문 순서대로 나열된 하루 일정이며, 각 장소는 좌표와 범주(식사 또는 비식사)를 가진다. 거리는 모두 하버사인 거리로 계산한다.

| 기호 | 정의 |
|---|---|
| $a$ | 기준점. 직전까지 유지된 마지막 비식사 장소의 좌표 |
| $r$ | 배정 권역의 반경(km). 소속 장소까지 거리의 80번째 백분위수 |
| $m$ | 권역 이름에 포함된 지역 수. "강남/잠실"이면 2 |
| $D$ | 하루 이동 범위의 상한. 도보 도시 8km, 차량 중심 지역 25km |
| $\tau$ | 권역 중심에서의 허용 반경(km) |

```math
\tau = \min\bigl(2r + 2 + 2.5\,(m-1),\; 0.75\,D\bigr)
```

목표는 제약을 위반한 장소를 제거하면서 정상 장소는 가능한 한 유지하는 것이다. 일정을 앞에서부터 한 번 처리하는 탐욕적 방법이므로 제거 수의 최소성은 보장하지 않는다.

## 2. 방법

### 2.1 처리 흐름

```mermaid
flowchart LR
  A["LLM<br/>일정 생성"] --> B["좌표 보강"]
  B --> C["repairDay()<br/>위반 장소 제거"]
  C --> D["빈 시간 보충"]
  D --> C
  D --> E["validateDay()<br/>잔여 위반 검사"]
  E --> F["planQueries()<br/>경로 조회 계획"]
```

보정은 유료 경로 API보다 먼저 실행하므로 제거될 장소에는 호출 비용이 들지 않는다. 빈 시간을 보충하는 단계는 이 저장소의 범위에 포함되지 않는다.

### 2.2 보정 규칙

규칙은 아래 순서로 적용하며, 제거할 때마다 사유와 거리를 `dropped`에 기록한다.

| 순서 | 규칙 | 대상 | 제거 조건 | 도보 도시 | 차량 중심 지역 | 결정 기록 |
|:-:|---|---|---|---:|---:|:-:|
| 1 | `zone-miss` | 비식사 | 권역 중심까지의 거리가 $\tau$ 초과 | 최대 6km | 최대 18.75km | [0002](docs/decisions/0002-one-source-of-truth.md), [0004](docs/decisions/0004-safety-valves.md) |
| 2 | `meal-poisoned` | 식사 | 기준점에서의 거리 초과(좌표 오류로 판정) | 100km | 100km | [0003](docs/decisions/0003-meals-are-stops-not-moves.md) |
| 3 | `meal-detour` | 식사 | 기준점에서의 거리 초과 | 5km | 15km | [0003](docs/decisions/0003-meals-are-stops-not-moves.md) |
| 4 | `long-leg` | 비식사 | 기준점에서의 이동 거리 초과 | 8km | 25km | [0001](docs/decisions/0001-code-enforces-llm-chooses.md) |
| 5 | `backtrack` | 비식사 | 3km 넘게 벗어난 뒤 이전 장소의 1.2km 이내로 복귀 | 동일 | 동일 | [0001](docs/decisions/0001-code-enforces-llm-chooses.md) |

권역 이탈 규칙에는 두 가지 예외를 둔다. 비식사 장소의 과반이 권역 밖이면 권역 배정이 잘못되었을 가능성이 크고, 권역의 후보 장소가 20곳 미만이면 제거한 자리를 다시 채우기 어렵다. 두 경우에는 장소를 제거하지 않고 검증기의 보고만 남긴다.

### 2.3 검증 항목

| 항목 | 위반 기준 | 탐지하는 형태 |
|---|---|---|
| `isolated` | 가장 가까운 다른 장소까지 12km 초과 | 홀로 떨어진 장소 |
| `day-too-wide` | 가장 먼 두 장소의 거리가 8km(차량 중심 지역 25km) 초과 | 짧은 이동이 이어져 넓게 퍼진 하루 |
| `zone-miss` | 권역 중심까지의 거리가 $\tau$ 초과 | 배정 권역 밖의 장소 |

세 항목은 서로 다른 형태의 위반을 탐지한다. 근거는 [0005](docs/decisions/0005-measure-the-day-size.md)에 정리했다.

### 2.4 경로 API 호출 계획

`planQueries()`는 구간마다 유료 조회가 필요한지 판정하고, `chooseMode()`는 화면에 표시할 이동수단을 결정한다. 두 함수는 네트워크 호출과 분리된 순수 함수이므로 비용 관련 로직을 API 키 없이 테스트할 수 있다([0006](docs/decisions/0006-ask-before-you-pay.md)).

## 3. 평가

### 3.1 결함 주입 실험

서울, 부산, 도쿄, 오사카의 권역 16곳에서 정상 일정 20,000건을 생성했다. 일정 하나는 비식사 장소 4–6곳과 식사 1곳으로 구성하고, 비식사 장소는 최근접 이웃 순서로 정렬했다. 각 일정에 네 유형 중 하나의 결함을 무작위로 주입한 뒤 보정 결과를 측정했다(난수 시드 42, `npm run bench`).

| 결함 유형 | 주입 | 탐지 | 재현율 |
|---|---:|---:|---:|
| 권역 이탈 `zone-miss` | 4,998 | 4,998 | 100.0% |
| 식사 우회 `meal-detour` | 5,055 | 5,052 | 99.9% |
| 좌표 오류 `meal-poisoned` | 5,005 | 5,005 | 100.0% |
| 되돌아가기 `backtrack` | 4,942 | 4,862 | 98.4% |

정상 장소 119,893곳 중 342곳(0.3%)이 잘못 제거되었고, 그중 336곳은 되돌아가기 규칙에서 발생했다. 탐지하지 못한 되돌아가기 80건은 모두 이탈 지점이 먼저 제거되어(권역 이탈 69건, 되돌아가기 11건) 되돌아가기 조건이 성립하지 않은 경우다.

주입한 결함은 임계값을 넘도록 생성했다. 따라서 이 실험은 규칙이 명세대로 동작하는지를 확인하는 검증이며, 실제 일정에 대한 탐지 성능의 추정치로 해석해서는 안 된다.

### 3.2 실서비스 적용 (2026)

웹, iOS, Android로 출시한 여행 일정 서비스에 적용하고, 일정 생성 엔진 전체를 10개 품질 기준으로 반복 검증했다. 이 모듈이 담당하는 과이동과 되돌아가기 항목은 적용 전 매 회차 기준을 통과하지 못했으나, 적용 후 위반이 0건이었다. 도쿄 4박 5일 일정을 10회 반복 생성했을 때 10회 모두 기준을 통과했다. 서비스에는 출시 후 3주 동안 90명이 가입했고 일정 906건이 생성되었다.

### 3.3 경로 API 비용

| 조치 | 근거 | 효과 |
|---|---|---|
| 900m 미만 구간은 로컬 추정치 사용 | 저장된 일정 666구간 중 29.6%가 900m 미만 | 호출 약 26% 감소 |
| 대중교통 조회를 국가별로 제한 | 일본 4km 이상 1,161구간 중 유효 응답 0건, 중국 380구간 중 2건 | 결과 변화 없이 무효 호출 제거 |
| 필요한 필드만 요청 | 도보·차량 조회에는 소요 시간과 거리만 필요 | 해당 호출 단가를 1,000건당 10달러에서 5달러로 절감 |

## 4. 사용 방법

Node.js 22.18 이상이 필요하며 런타임 의존성은 없다.

```bash
git clone https://github.com/kxngv1n/travel-route-repair && cd travel-route-repair
npm install        # 개발 의존성: typescript, @types/node
npm test           # 단위 테스트 30개
npm run demo       # 그림 1의 일정을 보정하고 구간별 조회 계획을 출력
npm run bench      # 3.1절의 결함 주입 실험 재현
```

```ts
import { repairDay, validateDay, planDayLegs } from "travel-route-repair";

const { day, dropped } = repairDay(llmDay, { destination: "도쿄" });
// dropped: [{ name: "신주쿠 소바", reason: "meal-detour", km: 9.1 }, ...]

validateDay(day, { destination: "도쿄" });   // []
planDayLegs(day, "도쿄");                    // 구간별 조회 대상 API와 표시할 이동수단
```

<details>
<summary><code>npm run demo</code> 출력</summary>

```
■ 도쿄 Day 2 · zone 아사쿠사/우에노

Dropped:
  - 신주쿠 소바       meal-detour    9.1 km
  - 도쿄 타워        zone-miss      6.5 km
  - 구로몬 시장       meal-poisoned  404.9 km
  - 나카미세 거리 야경   backtrack      0.1 km

Validator:
  before  5 violations  (isolated, day-too-wide, zone-miss)
  after   0 violations

Geometry (Tokyo-side stops):
  path     35.9 km →    6.7 km
  span      9.1 km →    4.2 km

Legs after repair (offline mode choice + paid queries we would make):
  센소지 → 아사쿠사 텐동                 263 m  walk      4 min  API calls: 0
  아사쿠사 텐동 → 우에노 공원             1971 m  transit  16 min  API calls: 1
  우에노 공원 → 도쿄돔 시티              2324 m  transit  18 min  API calls: 1
  도쿄돔 시티 → 아메요코 시장             2098 m  transit  17 min  API calls: 1
  total paid calls: 3 (naive: 8)
```

</details>

## 5. 한계와 향후 과제

- **재정렬 미지원.** 현재는 위반 장소를 제거하기만 한다. 순서만 잘못된 A→B→A 형태는 2-opt [2]와 같은 순서 교환으로 장소를 유지한 채 해결할 수 있으므로, 제거 전에 재정렬을 시도하도록 확장할 계획이다.
- **직선거리 사용.** 하천이나 철도로 단절된 지역에서는 실제 이동 거리가 더 길다. 경로 API에서 받은 소요 시간을 규칙에 반영하면 판정 정확도를 높일 수 있다.
- **고정 임계값.** 임계값은 운영 데이터를 참고해 수동으로 정했고 모든 도시에 동일하게 적용한다. 도시별 이동 거리 분포에서 추정하는 방식으로 확장할 수 있다.
- **시간 제약 제외.** 영업시간과 식사 시간대는 다루지 않는다.

## 6. 문서

| 설계 결정 기록 | 내용 |
|:-:|---|
| [0001](docs/decisions/0001-code-enforces-llm-chooses.md) | 장소 선택은 LLM이, 거리 제약은 코드가 담당한다 |
| [0002](docs/decisions/0002-one-source-of-truth.md) | 보정과 검증은 같은 임계값을 사용한다 |
| [0003](docs/decisions/0003-meals-are-stops-not-moves.md) | 식사 장소는 거리 계산의 기준점에서 제외한다 |
| [0004](docs/decisions/0004-safety-valves.md) | 제거가 더 큰 손실을 만드는 두 경우에는 보정하지 않는다 |
| [0005](docs/decisions/0005-measure-the-day-size.md) | 하루 이동 범위를 별도 항목으로 검사한다 |
| [0006](docs/decisions/0006-ask-before-you-pay.md) | 경로 API는 필요한 구간에만 호출한다 |

원본은 2026년 6–8월에 비공개 코드베이스에서 직접 작성했으며, 원본 소스(`validator.ts`, `routes.ts`, `cityCoords.ts`)는 수정 없이 [legacy/](legacy)에 보관한다. 이 저장소는 해당 기능을 독립 모듈로 재구성하고 테스트, 실험, 문서를 추가한 것이며, 재구성 과정에는 AI 코딩 도구(Claude Code)를 함께 사용했다. 단계별 이력과 원본 대비 변경 사항은 [개발 이력](docs/HISTORY.md)에 정리했다.

**관련 저장소** · [geo-zone-clustering](https://github.com/kxngv1n/geo-zone-clustering) (권역 생성) · [taste-vector-scoring](https://github.com/kxngv1n/taste-vector-scoring) (후보 선별) · [mtti-travel-type](https://github.com/kxngv1n/mtti-travel-type) (여행 성향 검사)

## 참고문헌

1. J. Xie, K. Zhang, J. Chen, T. Zhu, R. Lou, Y. Tian, Y. Xiao, and Y. Su, "TravelPlanner: A Benchmark for Real-World Planning with Language Agents," in *Proc. 41st International Conference on Machine Learning*, PMLR 235, pp. 54590–54613, 2024.
2. G. A. Croes, "A Method for Solving Traveling-Salesman Problems," *Operations Research*, vol. 6, no. 6, pp. 791–812, 1958.

---

<sub>MIT License · © 2026 김강빈 (Kangbin Kim) · 인하대학교 산업경영공학과</sub>
