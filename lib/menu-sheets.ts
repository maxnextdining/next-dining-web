/**
 * Google Sheets 메뉴 CMS 연동
 *
 * 시트 URL: https://docs.google.com/spreadsheets/d/1d_c97pg1fn5MWJV0d460BW-NYwV1hXK5XlMdABBpcQM
 * 시트 구조: brand_id | location | menu_name | price | category | sort_order | Image | menu_name_ja | note | note_ja
 * - location: 지점 연결용(빈 값 = 전 지점 공통). 보조 문구는 note(ko)/note_ja(ja)에 둔다.
 *
 * - 공개 읽기 설정 → CSV export URL로 fetch (API 키 불필요)
 * - ISR revalidate로 주기적 자동 반영
 */

import { splitCSVRows } from './sheets-cms';
import type { Lang } from './i18n';

const SHEET_ID = '1d_c97pg1fn5MWJV0d460BW-NYwV1hXK5XlMdABBpcQM';
const SHEET_NAME = '메뉴';
const CSV_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(SHEET_NAME)}`;

export interface SheetMenuItem {
  brandId: string;
  location: string;      // 빈 문자열이면 전 지점 공통
  menuName: string;
  price: string;
  category: string;
  sortOrder: number;
  note: string;          // 카드 보조 문구 (지점별 가격·옵션). 없으면 빈 문자열
}

/**
 * 화면용 가격 문자열 → JSON-LD offers.
 * "83,000원~160,000원" 같은 범위는 AggregateOffer(lowPrice/highPrice)로,
 * 그 외 문자열은 기존 동작(price 그대로)을 유지한다.
 */
export function buildOffer(price: string): Record<string, unknown> {
  const m = price.match(/^\s*([\d,]+)원\s*~\s*([\d,]+)원\s*$/);
  if (m) {
    return {
      "@type": "AggregateOffer",
      lowPrice: Number(m[1].replace(/,/g, "")),
      highPrice: Number(m[2].replace(/,/g, "")),
      priceCurrency: "KRW",
    };
  }
  return { "@type": "Offer", price, priceCurrency: "KRW" };
}

/** CSV 한 줄 파싱 — 쌍따옴표 내 쉼표 처리 */
function parseCSVLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

/** Google Sheets에서 메뉴 데이터 fetch */
export async function fetchMenuData(lang: Lang = 'ko'): Promise<SheetMenuItem[]> {
  try {
    const res = await fetch(CSV_URL, { next: { revalidate: 3600 } });
    if (!res.ok) {
      console.error(`[menu-sheets] fetch failed: ${res.status}`);
      return [];
    }

    const text = await res.text();
    const lines = splitCSVRows(text);
    if (lines.length === 0) return [];

    // 헤더에서 menu_name_ja 컬럼 위치 탐색 (없으면 -1; 맨 오른쪽 append라 기존 위치 인덱스 보존)
    const header = parseCSVLine(lines[0]);
    const jaIdx = header.indexOf('menu_name_ja');
    const noteIdx = header.indexOf(lang === 'ja' ? 'note_ja' : 'note');
    const noteKoIdx = header.indexOf('note');
    const rows = lines.slice(1);

    return rows
      .map((line) => {
        const cols = parseCSVLine(line);
        if (cols.length < 3 || !cols[0]) return null;
        const nameJa =
          lang === 'ja' && jaIdx >= 0 ? cols[jaIdx]?.trim() ?? '' : '';
        return {
          brandId: cols[0],
          location: cols[1] || '',
          menuName: nameJa || cols[2] || '',
          price: cols[3] || '',
          category: cols[4] || '',
          sortOrder: parseInt(cols[5], 10) || 99,
          // ja에 note_ja가 비어 있으면 ko note로 대체 (가격만 단독 노출 방지)
          note:
            (noteIdx >= 0 ? cols[noteIdx]?.trim() : '') ||
            (lang === 'ja' && noteKoIdx >= 0 ? cols[noteKoIdx]?.trim() : '') ||
            '',
        };
      })
      .filter((item): item is SheetMenuItem => item !== null)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  } catch (err) {
    console.error('[menu-sheets] error:', err);
    return [];
  }
}

/** 특정 브랜드의 메뉴만 추출 */
export async function fetchBrandMenu(brandId: string, lang: Lang = 'ko'): Promise<SheetMenuItem[]> {
  const all = await fetchMenuData(lang);
  return all.filter((m) => m.brandId === brandId);
}

/** 브랜드별 메뉴 맵 (전체 fetch 1회로 모든 브랜드 분배) */
export async function fetchMenuByBrand(lang: Lang = 'ko'): Promise<Record<string, SheetMenuItem[]>> {
  const all = await fetchMenuData(lang);
  const map: Record<string, SheetMenuItem[]> = {};
  for (const item of all) {
    if (!map[item.brandId]) map[item.brandId] = [];
    map[item.brandId].push(item);
  }
  return map;
}
