# =====================================================
# fix_ids.py - 과대 불출(out) 레코드 ID 정규화 스크립트(1회용)
# - 과거 나노초(time_ns)로 저장되어 JavaScript Number.MAX_SAFE_INTEGER
#   (9,007,199,254,740,991)를 초과한 'out' 레코드의 ID 정밀도 깨짐 문제 해결
# - 대상 ID를 밀리초 단위로 축소(// 1,000,000)하고 기존 ID와 중복되지 않게 조정
# - 실행 방법 (data.json이 있는 backend 폴더에서): python3 fix_ids.py
#   (실행 전 cp data.json data.json.bak 으로 백업 권장)
# =====================================================

import json
import os

# 재고/이력 JSON 파일 경로 (backend/data.json)
DB_FILE = os.path.join(os.path.dirname(__file__), 'data.json')

# JavaScript에서 정밀도 손실 없이 표현할 수 있는 최대 안전 정수
JS_MAX_SAFE = 9007199254740991


# ─────────────────────────────────────────────────────
# 불출(out) ID 축소 및 중복 방지 메인 함수
# - data.json 로드 및 기존 전체 ID 집합 구성
# - kind == 'out' 이면서 JS_MAX_SAFE를 초과하는 정수 ID를 밀리초 단위로 축소
# - 변경된 항목이 있을 때만 data.json에 저장하고 처리 건수 출력
# ─────────────────────────────────────────────────────
def main():
    if not os.path.exists(DB_FILE):
        print('data.json 을 찾을 수 없습니다. 이 스크립트를 data.json 과 같은 폴더에 두고 실행하세요.')
        return

    with open(DB_FILE, 'r', encoding='utf-8') as f:
        data = json.load(f)

    # 기존 레코드들의 ID 집합(중복 ID 생성 방지용)
    existing = {d.get('id') for d in data}
    fixed = 0

    for d in data:
        rid = d.get('id')
        # 불출('out') 레코드 중 JS 안전 정수를 넘는 나노초 ID만 축소 대상
        if d.get('kind') == 'out' and isinstance(rid, int) and rid > JS_MAX_SAFE:
            new_id = rid // 1000000
            while new_id in existing:
                new_id += 1
            existing.discard(rid)
            existing.add(new_id)
            d['id'] = new_id
            fixed += 1

    if fixed:
        with open(DB_FILE, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        print(f'완료: {fixed}건의 불출 ID를 고쳤습니다. 이제 취소가 정상 동작합니다.')
    else:
        print('고칠 항목이 없습니다. (이미 정상이거나 해당 건이 없음)')


if __name__ == '__main__':
    main()