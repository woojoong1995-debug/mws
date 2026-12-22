# =====================================================
# database.py - 재고/입출고 데이터 저장소 및 전산 CSV 유틸리티
# - data.json 읽기, 그리고 json_store를 통한 잠금·원자적 저장
# - 중복 ID 방지 레코드 추가(add_record) 및 삭제(delete_record)
# - 품번 첫 글자(1순위) / 품목명 키워드(2순위) 기반 카테고리 자동 분류
# - 전산 대조용 현재 재고 CSV(UTF-8 BOM, 7개 컬럼) 생성
# =====================================================

import csv
import io
import os
import time

from json_store import read_json, run_edit

# 재고 및 입출고 이력이 저장되는 JSON 파일 경로 (backend/data.json)
DB_FILE = os.path.join(os.path.dirname(__file__), 'data.json')


# ─────────────────────────────────────────────────────
# 재고/이력 데이터 불러오기
# - data.json이 없으면 빈 리스트([]) 반환
# - 파일이 비었거나 JSON이 깨져 있으면 예외 (빈 목록으로 덮어쓰지 않음)
# ─────────────────────────────────────────────────────
def load_data():
    return read_json(DB_FILE, [])


# ─────────────────────────────────────────────────────
# 새 레코드에 ID를 붙이고 목록에 추가 (이미 잠긴 목록에 사용)
# - 'id'가 없으면 밀리초 타임스탬프 기준으로 고유 ID 생성
# - 기존 레코드와 ID가 겹치지 않도록 while 루프로 중복 방지
# ─────────────────────────────────────────────────────
def assign_id(data, record):
    if 'id' not in record:
        new_id = int(time.time() * 1000)
        existing = {d.get('id') for d in data}
        while new_id in existing:
            new_id += 1
        record['id'] = new_id
    data.append(record)
    return record


# ─────────────────────────────────────────────────────
# 새 레코드 추가
# - 읽기부터 저장까지 data.json 잠금을 유지
# ─────────────────────────────────────────────────────
def add_record(record):
    def work(docs):
        return assign_id(docs[DB_FILE].data, record)

    return run_edit([(DB_FILE, [])], work)


# ─────────────────────────────────────────────────────
# 레코드 삭제
# - record_id와 일치하는 항목을 제거하고 저장
# - 대상 항목이 없으면 False 반환
# ─────────────────────────────────────────────────────
def delete_record(record_id):
    deleted = {'ok': False}

    def work(docs):
        doc = docs[DB_FILE]
        new_data = [d for d in doc.data if d.get('id') != record_id]
        if len(new_data) == len(doc.data):
            doc.skip = True
            return
        doc.data = new_data
        deleted['ok'] = True

    run_edit([(DB_FILE, [])], work)
    return deleted['ok']


# ─────────────────────────────────────────────────────
# 카테고리 자동 감지
# - 1순위: 품번(code) 첫 글자 규칙(A/B/C/E/F/G/H/Q)
# - 2순위: 품목명(name) 키워드 매칭
# - 어느 쪽에도 해당하지 않으면 '기타' 반환
# ─────────────────────────────────────────────────────
def detect_category(name, code=''):
    c = (code or '').strip().upper()
    n = (name or '').lower().replace(' ', '').replace('.', '').replace('-', '')

    # 1순위: 품번 접두어 기준 분류
    if c:
        first = c[0]
        if first == 'A':
            return '손발원단' if ('발' in n or '손' in n or '마스크' in n) else '원단'
        if first == 'B':
            return '스티커'
        if first == 'C':
            return '필름'
        if first == 'E':
            return '단상자'
        if first == 'F':
            return '인박스'
        if first == 'G':
            return '카톤'
        if first == 'H':
            return '튜브'
        if first == 'Q':
            return '사급제품'

    # 보조: 품번이 비어 있거나 위 접두어에 없을 때만 품목명 확인
    if '필름' in n:
        return '필름'
    if '카톤' in n:
        return '카톤'
    if '단상자' in n:
        return '단상자'
    if '인박스' in n:
        return '인박스'
    if '스티커' in n:
        return '스티커'
    if '튜브' in n:
        return '튜브'
    if '원단' in n and ('발' in n or '손' in n or '마스크' in n):
        return '손발원단'
    if '원단' in n:
        return '원단'
    return '기타'


# ─────────────────────────────────────────────────────
# 전산 대조용 현재 재고 CSV 내보내기
# - 소진되지 않은(not depleted) 입고('in') 및 환입('hwanjip') 재고만 추출
# - 컬럼: 품번, LotNo, 품목명, 창고, 위치, 수량, 단위
# - 원단(fabric_unit) 및 일반 품목(unit) 단위를 한글/전산 단위로 변환
# - 엑셀 한글 깨짐 방지를 위해 UTF-8 BOM('\ufeff') 접두사 추가
# ─────────────────────────────────────────────────────
def export_to_csv():
    data = load_data()
    data = [d for d in data if d.get('kind') in ('in', 'hwanjip') and not d.get('depleted')]
    if not data:
        return ''

    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(['품번', 'LotNo', '품목명', '창고', '위치', '수량', '단위'])

    unit_map = {
        'roll': '롤',
        'kg': 'kg',
        'm': 'm',
        'set': 'SET',
        'ea': '개',
    }

    for d in data:
        if d.get('item_type') == 'fabric':
            fu = d.get('fabric_unit', 'roll')
            if fu == 'kg':
                qty = d.get('weight') or d.get('qty', 0)
            elif fu == 'm':
                qty = d.get('meters') or d.get('qty', 0)
            else:
                qty = d.get('rolls') if d.get('rolls') is not None else d.get('qty', 0)
            unit = unit_map.get(fu, '롤')
        else:
            qty = d.get('qty', 0)
            unit = unit_map.get(d.get('unit', ''), '개')

        writer.writerow([
            d.get('code', ''),
            d.get('lot', ''),
            d.get('name', ''),
            d.get('wh', ''),
            d.get('loc', ''),
            qty,
            unit,
        ])

    return '\ufeff' + output.getvalue()

def save_data(data):
    snapshot = list(data) if data is not None else []

    def work(docs):
        docs[DB_FILE].data = list(snapshot)

    run_edit([(DB_FILE, [])], work)