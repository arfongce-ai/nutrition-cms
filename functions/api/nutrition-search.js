const jsonHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': 'content-type',
};

// 같은 검색어는 동일 결과를 반환하므로(공식/공공 DB는 자주 안 바뀜) Cloudflare 엣지에 캐시.
// 캐시 히트 시 D1을 아예 타지 않음 — 무료 D1 일일 읽기 한도를 아끼는 1차 방어선.
const EDGE_CACHE_SECONDS = 60 * 60 * 24; // 24시간

export async function onRequestOptions() {
  return new Response(null, { headers: jsonHeaders });
}

export async function onRequestGet(context) {
  try {
    return await handleSearch(context || {});
  } catch (error) {
    console.error('nutrition-search failed', error?.message || error);
    return json({ ok: false, code: 'search_unavailable', message: '검색 서버가 잠시 안 돼요. 직접 등록·자주 먹는 음식은 계속 사용할 수 있어요.', candidates: [], meta: { degraded: true } }, 503);
  }
}

async function handleSearch({ request, env, waitUntil }) {
  const url = new URL(request.url);
  const query = String(url.searchParams.get('q') || '').trim();
  const limit = clamp(Number(url.searchParams.get('limit') || 8), 1, 20);

  if (!query) {
    return json({ ok: false, message: '검색어가 필요합니다.', candidates: [] }, 400);
  }

  if (query.length > 120) {
    return json({ ok: false, message: '검색어는 120자 이내로 입력해주세요.', candidates: [] }, 400);
  }

  if (!env.NUTRITION_DB) {
    return json(
      {
        ok: false,
        message: '서버 영양 DB가 아직 연결되지 않았습니다.',
        candidates: [],
        code: 'search_unavailable',
        meta: { official: 'unavailable', publicExact: 'unavailable', publicMatch: 'unavailable', degraded: true },
      },
      503,
    );
  }

  const cache = globalThis.caches?.default || null;
  // 캐시 키를 정규화(공백 제거·소문자·limit 고정)해 표기만 다른 같은 검색어가
  // 각각 D1을 타지 않게 한다.
  const cacheUrl = new URL(url.origin + url.pathname);
  cacheUrl.searchParams.set('q', compactText(query).toLowerCase());
  cacheUrl.searchParams.set('limit', String(limit));
  const cacheKey = new Request(cacheUrl.toString(), request);
  if (cache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
    } catch (error) {
      console.error('nutrition-search cache match failed', error?.message || error);
    }
  }

  const [official, publicResult] = await Promise.all([
    searchOfficialMenus(env.NUTRITION_DB, query, limit),
    searchPublicFoods(env.NUTRITION_DB, query, limit),
  ]);
  const officialRows = official.rows;
  const publicRows = publicResult.rows;
  const meta = {
    official: official.status,
    publicExact: publicResult.exactStatus,
    publicMatch: publicResult.matchStatus,
    degraded: official.status !== 'ok' || publicResult.exactStatus !== 'ok' || publicResult.matchStatus === 'unavailable',
  };

  const normalizedQuery = compactText(query).toLowerCase();
  const exactPublicRows = publicRows.filter((row) => compactText(row.food_name).toLowerCase() === normalizedQuery);
  const remainingPublicRows = publicRows
    .filter((row) => !exactPublicRows.includes(row))
    .sort((left, right) => rankPublicFoodName(left.food_name, normalizedQuery) - rankPublicFoodName(right.food_name, normalizedQuery));
  const candidates = [
    ...exactPublicRows.map(toPublicFoodCandidate),
    ...officialRows.map(toOfficialCandidate),
    ...remainingPublicRows.map(toPublicFoodCandidate),
  ].slice(0, limit);

  const response = json({ ok: true, query, candidates, meta });
  response.headers.set('cache-control', `public, max-age=${EDGE_CACHE_SECONDS}`);
  if (cache && !meta.degraded) {
    const put = Promise.resolve().then(() => cache.put(cacheKey, response.clone())).catch((error) => {
      console.error('nutrition-search cache put failed', error?.message || error);
    });
    if (typeof waitUntil === 'function') waitUntil(put);
    else await put;
  }
  return response;
}

async function searchOfficialMenus(db, query, limit) {
  // brands/brand_menus는 공식 등록 브랜드 메뉴만 담는 소규모 테이블이라 풀스캔 비용이 낮음 — 그대로 유지.
  const like = `%${escapeLike(query)}%`;
  const compactLike = `%${escapeLike(compactText(query))}%`;

  try {
    const result = await db
      .prepare(
        `
          SELECT
            brand_menus.menu_id,
            brand_menus.menu_name,
            brand_menus.aliases_json,
            brand_menus.item_code_val,
            brand_menus.serving_label,
            brand_menus.serving_size_g,
            brand_menus.calories_kcal,
            brand_menus.carbohydrates_g,
            brand_menus.protein_g,
            brand_menus.fat_g,
            brand_menus.saturated_fat_g,
            brand_menus.trans_fat_g,
            brand_menus.sugar_g,
            brand_menus.sodium_mg,
            brand_menus.caffeine_mg,
            brand_menus.source_label,
            brand_menus.detail_deeplink_url,
            brand_menus.image_url,
            brands.brand_name,
            brands.category
          FROM brand_menus
          JOIN brands ON brands.brand_id = brand_menus.brand_id
          WHERE
            brands.brand_name LIKE ? ESCAPE '\\'
            OR brand_menus.menu_name LIKE ? ESCAPE '\\'
            OR REPLACE(brand_menus.menu_name, ' ', '') LIKE ? ESCAPE '\\'
            OR brand_menus.aliases_json LIKE ? ESCAPE '\\'
          ORDER BY
            CASE
              WHEN brands.brand_name || ' ' || brand_menus.menu_name = ? THEN 0
              WHEN brand_menus.menu_name = ? THEN 1
              WHEN brand_menus.menu_name LIKE ? ESCAPE '\\' THEN 2
              WHEN brands.brand_name LIKE ? ESCAPE '\\' THEN 3
              ELSE 4
            END,
            brand_menus.menu_name
          LIMIT ?
        `,
      )
      .bind(like, like, compactLike, like, query, query, like, like, limit)
      .all();
    logRowsRead('official', result);
    return { rows: result.results || [], status: 'ok' };
  } catch (error) {
    console.error('nutrition-search official failed', error?.message || error);
    return { rows: [], status: 'unavailable' };
  }
}

const PUBLIC_FOOD_COLUMNS = `
  public_foods.food_id,
  public_foods.food_code,
  public_foods.db_type,
  public_foods.food_name,
  public_foods.category_large,
  public_foods.category_middle,
  public_foods.category_small,
  public_foods.serving_basis,
  public_foods.serving_weight,
  public_foods.calories_kcal,
  public_foods.carbohydrates_g,
  public_foods.protein_g,
  public_foods.fat_g,
  public_foods.saturated_fat_g,
  public_foods.trans_fat_g,
  public_foods.sugar_g,
  public_foods.sodium_mg,
  public_foods.fiber_g,
  public_foods.leucine_mg,
  public_foods.caffeine_mg,
  public_foods.manufacturer_name,
  public_foods.importer_name,
  public_foods.distributor_name,
  public_foods.report_no,
  public_foods.source_name,
  public_foods.source_file,
  public_foods.standard_date
`;

// matched 상한: 흔한 검색어라도 조인·정렬 범위를 이만큼으로 자른다.
// 완전일치는 별도 인덱스 조회로 보장하므로 상한에 걸려 사라지지 않는다.
const MATCHED_LIMIT_MULTIPLIER = 10;

async function searchPublicFoods(db, query, limit) {
  // public_foods는 공공 식품영양성분 DB(수만~수십만 행)라 LIKE '%q%' 풀스캔이
  // D1 무료 읽기 한도(하루 500만 행)를 소진시킨 주범이었다(2026-12-19 한도 초과).
  // - 3글자 이상: public_foods_fts(trigram) MATCH 1회. ESCAPE 붙은 LIKE는 trigram
  //   인덱스 최적화가 꺼져 풀스캔이 되므로 쓰지 않는다.
  // - 1~2글자: trigram이 못 찾으므로 B-tree 인덱스를 타는 범위 접두 검색.
  // - FTS가 없거나 조회가 실패해도 풀스캔 LIKE로 폴백하지 않는다. 공공 결과만
  //   비우고 공식 메뉴 결과는 그대로 반환해, 한도를 태우며 조용히 도는 일을 막는다.
  //   (마이그레이션 0002_public_foods_fts.sql 적용 여부는 운영 DB에서 확인할 것)
  const normalized = normalizeSearchText(query);
  if (!normalized) return { rows: [], exactStatus: 'ok', matchStatus: 'ok' };

  // FTS 조회가 실패해도 완전일치 결과는 살린다(둘을 따로 잡는다).
  const useFts = [...normalized].length >= 3;
  const [exact, matched] = await Promise.all([
    searchPublicFoodsExact(db, query, normalized).then((rows) => ({ rows, status: 'ok' })).catch((error) => {
      console.error('nutrition-search public exact failed', error?.message || error);
      return { rows: [], status: 'unavailable' };
    }),
    (useFts
      ? searchPublicFoodsFts(db, query, normalized, limit)
      : searchPublicFoodsPrefix(db, query, normalized, limit)
    ).then((rows) => ({ rows, status: useFts ? 'fts' : 'prefix' })).catch((error) => {
      console.error('nutrition-search public match failed', error?.message || error);
      return { rows: [], status: 'unavailable' };
    }),
  ]);
  const seen = new Set(exact.rows.map((row) => row.food_id));
  return {
    rows: [...exact.rows, ...matched.rows.filter((row) => !seen.has(row.food_id))].slice(0, limit),
    exactStatus: exact.status,
    matchStatus: matched.status,
  };
}

async function searchPublicFoodsExact(db, query, normalized) {
  const result = await db
    .prepare(
      `
        SELECT ${PUBLIC_FOOD_COLUMNS}
        FROM public_foods
        WHERE public_foods.food_name = ?1 OR public_foods.search_name = ?2
        ORDER BY public_foods.standard_date DESC, public_foods.food_name
        LIMIT 20
      `,
    )
    .bind(query, normalized)
    .all();
  logRowsRead('public-exact', result);
  return result.results || [];
}

async function searchPublicFoodsFts(db, query, normalized, limit) {
  // search_name은 공백·기호를 제거한 형태라 정규화한 검색어로 MATCH 하면
  // "김치 찌개"처럼 띄어 쓴 검색어도 잡힌다. 따옴표는 ""로 이스케이프해
  // MATCH 구문 주입을 막는다.
  const matchQuery = `{food_name search_name} : "${normalized.replaceAll('"', '""')}"`;
  const result = await db
    .prepare(
      `
        WITH matched AS (
          SELECT rowid FROM public_foods_fts
          WHERE public_foods_fts MATCH ?1
          LIMIT ?2
        )
        SELECT ${PUBLIC_FOOD_COLUMNS}
        FROM matched
        JOIN public_foods ON public_foods.food_id = matched.rowid
        ORDER BY
          CASE
            WHEN public_foods.food_name = ?3 THEN 0
            WHEN public_foods.search_name LIKE ?4 ESCAPE '\\' THEN 1
            ELSE 2
          END,
          public_foods.standard_date DESC,
          public_foods.food_name
        LIMIT ?5
      `,
    )
    .bind(matchQuery, limit * MATCHED_LIMIT_MULTIPLIER, query, `${escapeLike(normalized)}%`, limit)
    .all();
  logRowsRead('public-fts', result);
  return result.results || [];
}

async function searchPublicFoodsPrefix(db, query, normalized, limit) {
  // 접두 LIKE는 한글에서 인덱스를 안 탈 수 있어(로컬 SQLite 확인: SCAN) 범위
  // 조건으로 쓴다. idx_public_foods_name / idx_public_foods_search_name을 탄다.
  const upperBound = `${normalized}\uFFFF`;
  const result = await db
    .prepare(
      `
        WITH matched AS (
          SELECT food_id FROM public_foods
          WHERE
            (food_name >= ?1 AND food_name < ?2)
            OR (search_name >= ?1 AND search_name < ?2)
          LIMIT ?3
        )
        SELECT ${PUBLIC_FOOD_COLUMNS}
        FROM matched
        JOIN public_foods ON public_foods.food_id = matched.food_id
        ORDER BY
          CASE WHEN public_foods.food_name = ?4 THEN 0 ELSE 1 END,
          public_foods.standard_date DESC,
          public_foods.food_name
        LIMIT ?5
      `,
    )
    .bind(normalized, upperBound, limit * MATCHED_LIMIT_MULTIPLIER, query, limit)
    .all();
  logRowsRead('public-prefix', result);
  return result.results || [];
}

function logRowsRead(label, result) {
  // 검색 1회 D1 읽기 비용을 보이게 남긴다(한도 재발 조기 감지용).
  const rowsRead = result?.meta?.rows_read;
  if (Number.isFinite(rowsRead)) console.log(`nutrition-search ${label} rows_read=${rowsRead}`);
}

// scripts/import-public-nutrition-xlsx.mjs의 normalizeSearchText와 같은 규칙:
// 영문 소문자 + 숫자·한글만 남긴다(search_name이 이 형태로 저장돼 있음).
function normalizeSearchText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^0-9a-z가-힣]+/g, '');
}

function toOfficialCandidate(row) {
  const name = row.brand_name && !String(row.menu_name).includes(row.brand_name) ? `${row.brand_name} ${row.menu_name}` : row.menu_name;
  const serving = row.serving_label || (row.serving_size_g ? `${row.serving_size_g}g` : '1회 제공량');
  const servingDetails = parseServingDetails(serving, row.serving_size_g);

  return {
    id: `server-menu-${row.menu_id}`,
    kind: 'server-official-db',
    name,
    brand: row.brand_name || '',
    category: row.category || '공식 메뉴 DB',
    serving,
    grams: '1',
    sourceLabel: row.source_label || '공식 영양정보',
    sourceUrl: row.detail_deeplink_url || '',
    official: true,
    imageUrl: row.image_url || '',
    itemCode: row.item_code_val || '',
    nutrients: createNutrients(row),
    perServing: true,
    servingAmount: servingDetails.amount,
    servingUnit: servingDetails.unit,
  };
}

function toPublicFoodCandidate(row) {
  const brand = row.manufacturer_name || row.distributor_name || row.importer_name || '';
  const category = [row.db_type, row.category_large, row.category_middle, row.category_small].filter(Boolean).join(' · ');
  const servingBasis = row.serving_basis || '';
  const packageWeight = row.serving_weight || '';
  const serving = servingBasis && packageWeight && servingBasis !== packageWeight
    ? `${servingBasis} 기준 · 제품 ${packageWeight}`
    : servingBasis || packageWeight;

  return {
    id: `server-public-${row.food_id}`,
    kind: 'server-public-food-db',
    name: row.food_name,
    brand,
    category: category || '공공 식품영양 DB',
    serving,
    grams: extractServingAmount(servingBasis) || extractServingAmount(packageWeight) || '100',
    sourceLabel: row.source_name || '식품영양성분 공공 DB',
    sourceUrl: '',
    official: true,
    imageUrl: '',
    itemCode: row.food_code || row.report_no || '',
    nutrients: createNutrients(row),
    meta: {
      sourceFile: row.source_file || '',
      standardDate: row.standard_date || '',
      reportNo: row.report_no || '',
    },
  };
}

function createNutrients(row) {
  return {
    calories: numberOrZero(row.calories_kcal),
    carb: numberOrZero(row.carbohydrates_g),
    sugar: numberOrZero(row.sugar_g),
    protein: numberOrZero(row.protein_g),
    fat: numberOrZero(row.fat_g),
    saturatedFat: numberOrZero(row.saturated_fat_g),
    transFat: numberOrZero(row.trans_fat_g),
    sodium: numberOrZero(row.sodium_mg),
    fiber: numberOrZero(row.fiber_g),
    leucine: numberOrZero(row.leucine_mg),
    caffeine: numberOrZero(row.caffeine_mg),
  };
}

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: jsonHeaders,
  });
}

function compactText(value) {
  return String(value || '').replace(/\s+/g, '');
}

function rankPublicFoodName(foodName, normalizedQuery) {
  const normalizedName = compactText(foodName).toLowerCase();
  if (normalizedName === normalizedQuery) return 0;
  if (normalizedName.endsWith(normalizedQuery)) return 1;
  if (normalizedName.startsWith(normalizedQuery)) return 2;
  if (normalizedName.includes(normalizedQuery)) return 3;
  return 4;
}

function escapeLike(value) {
  return String(value || '').replace(/[\\%_]/g, (match) => `\\${match}`);
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function extractServingAmount(value) {
  const match = String(value || '').match(/(\d+(?:\.\d+)?)\s*(?:g|ml)/i);
  return match?.[1] || '';
}

function parseServingDetails(label, fallbackGrams = 0) {
  const matches = [...String(label || '').matchAll(/(\d+(?:\.\d+)?)\s*(kg|g|ml|mL|l|L|개|잔|봉|팩|병|캔|컵|그릇|조각|인분|회)/gi)];
  const match = matches[matches.length - 1];
  if (match) {
    const rawUnit = String(match[2]);
    const lowerUnit = rawUnit.toLowerCase();
    const unit = lowerUnit === 'ml' ? 'mL' : lowerUnit === 'l' ? 'L' : lowerUnit === 'kg' ? 'kg' : lowerUnit === 'g' ? 'g' : rawUnit;
    return { amount: Number(match[1]) || 1, unit };
  }
  if (Number(fallbackGrams) > 0) return { amount: Number(fallbackGrams), unit: 'g' };
  return { amount: 1, unit: '회' };
}
