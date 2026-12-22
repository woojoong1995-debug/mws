# =====================================================
# build_catalog.py - 기존 재고 이력 기반 품목 카탈로그 초기 생성 스크립트(1회용)
# - data.json의 기존 기록에서 품번(code), 품목명(name), 카테고리(cat),
#   품목 유형(item_type)을 추출해 catalog.json을 생성 또는 보완
# - 카탈로그 기능을 처음 도입할 때 1회 실행하며, 이후 운영 중에는
#   입고/환입 등록 시 catalog.upsert_catalog()를 통해 자동 누적됨
# - 실행 방법 (backend 폴더에서): python3 build_catalog.py
# =====================================================

import json
import os

# 재고/입출고 데이터가 들어있는 JSON 파일 경로 (backend/data.json)
DB_FILE = os.path.join(os.path.dirname(__file__), 'data.json')

# 생성 또는 갱신할 품목 카탈로그 JSON 파일 경로 (backend/catalog.json)
CATALOG_FILE = os.path.join(os.path.dirname(__file__), 'catalog.json')


# ─────────────────────────────────────────────────────
# 카탈로그 초기 구축/보완 메인 함수
# - data.json 존재 여부 확인 및 기존 catalog.json 로드
# - 품번(code) 기준으로 기존 항목의 빈 품목명/카테고리를 채우거나
#   없는 품번은 신규 항목으로 추가한 뒤 catalog.json에 저장
# ─────────────────────────────────────────────────────
def main():
    if not os.path.exists(DB_FILE):
        print('data.json 을 찾을 수 없습니다.')
        return

    with open(DB_FILE, 'r', encoding='utf-8') as f:
        data = json.load(f)

    # 기존 catalog.json이 있으면 이어서 사용하고, 없으면 빈 리스트로 시작
    catalog = []
    if os.path.exists(CATALOG_FILE):
        try:
            with open(CATALOG_FILE, 'r', encoding='utf-8') as f:
                catalog = json.load(f)
        except (json.JSONDecodeError, IOError):
            catalog = []

    # 품번(code) 기준 빠른 조회/갱신을 위한 인덱스 맵 구성
    by_code = {}
    for c in catalog:
        code = (c.get('code') or '').strip()
        if code:
            by_code[code] = c

    added = 0
    updated = 0

    # data.json 레코드를 순회하며 품목 기준 정보 수집/보완
    for d in data:
        code = (d.get('code') or '').strip()
        if not code:
            continue
        name = (d.get('name') or '').strip()
        cat = (d.get('cat') or '').strip()
        item_type = d.get('item_type') or 'normal'

        if code in by_code:
            c = by_code[code]
            # 기존 카탈로그 항목에 비어 있는 품목명/카테고리만 보완
            if name and not c.get('name'):
                c['name'] = name
                updated += 1
            if cat and not c.get('cat'):
                c['cat'] = cat
        else:
            entry = {
                'code': code,
                'name': name,
                'cat': cat,
                'item_type': item_type,
            }
            catalog.append(entry)
            by_code[code] = entry
            added += 1

    # 한글 보존(ensure_ascii=False) 및 가독성(indent=2)으로 catalog.json 저장
    with open(CATALOG_FILE, 'w', encoding='utf-8') as f:
        json.dump(catalog, f, ensure_ascii=False, indent=2)

    print(f'완료: 카탈로그 {len(catalog)}개 품목 (신규 {added}, 보완 {updated})')


if __name__ == '__main__':
    main()