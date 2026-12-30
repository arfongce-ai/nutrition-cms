import { verifyMemberConnection } from '../_shared/memberAuth.js';

const jsonHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization',
};

export function onRequestOptions() {
  return new Response(null, { headers: jsonHeaders });
}

export async function onRequestPost({ request, env }) {
  const auth = await verifyMemberConnection(request, env);
  if (!auth.ok) return json({ ok: false, code: auth.code, message: auth.message }, auth.status);
  if (!env.AI && !env.OPENAI_API_KEY) {
    return json({ ok: false, code: 'vision_not_configured', message: '비전 분석 키가 설정되지 않았습니다.' }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, message: '올바른 이미지 요청이 아닙니다.' }, 400);
  }

  const image = String(body?.image || '');
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(image) || image.length > 6_000_000) {
    return json({ ok: false, message: '지원하지 않거나 너무 큰 이미지입니다.' }, 400);
  }

  let outputText = '';
  let provider = '';
  let quotaExceeded = false;
  let aiError = null;
  let parseRetried = false;
  let rawCount = 0;

  if (env.AI) {
    try {
      const result = await env.AI.run('@cf/google/gemma-4-26b-a4b-it', {
        messages: [
          { role: 'system', content: '당신은 음식 사진 분석기입니다. 설명 없이 유효한 JSON 객체만 반환합니다.' },
          {
            role: 'user',
            content: [
              { type: 'text', text: createRecognitionPrompt() },
              { type: 'image_url', image_url: { url: image } },
            ],
          },
        ],
        // 2026-11-14: 반환 가능 음식을 8→15개로 늘리면서 토큰 예산도 같이 늘림(안 늘리면 음식이
        // 많은 사진에서 JSON이 중간에 잘려 파싱 실패 → 오히려 0개로 돌아오는 역효과가 남).
        max_completion_tokens: 2200,
        reasoning_effort: 'low',
        chat_template_kwargs: { enable_thinking: false },
        temperature: 0.1,
        response_format: { type: 'json_object' },
      });
      outputText = extractWorkersAiText(result);
      // 예외 없이 빈 글만 온 경우도 "음식 없음"이 아니라 분석 실패다.
      if (!outputText.trim()) { outputText = ''; aiError = new Error('vision_empty_response'); }
      provider = 'cloudflare-gemma-fast';
    } catch (error) {
      quotaExceeded = quotaExceeded || isAiQuotaError(error);
      aiError = error;
      console.error('Cloudflare Gemma vision failed', error);
    }
  }

  let parsed = parseJsonObject(outputText);

  // 응답은 왔는데 JSON 파싱이 깨진 경우에만 무료 모델로 1회 재시도한다.
  // (음식이 정말 없어서 빈 배열인 경우까지 재시도하면 무료 한도만 두 배로 쓴다.)
  if (env.AI && outputText && !parsed && !quotaExceeded) {
    parseRetried = true;
    try {
      const retry = await env.AI.run('@cf/google/gemma-4-26b-a4b-it', {
        messages: [
          { role: 'system', content: '당신은 음식 사진 분석기입니다. 설명 없이 유효한 JSON 객체만 반환합니다.' },
          { role: 'user', content: [
            { type: 'text', text: createRecognitionPrompt() },
            { type: 'image_url', image_url: { url: image } },
          ] },
        ],
        max_completion_tokens: 2200,
        reasoning_effort: 'low',
        chat_template_kwargs: { enable_thinking: false },
        temperature: 0,
        response_format: { type: 'json_object' },
      });
      const retryText = extractWorkersAiText(retry);
      const retryParsed = parseJsonObject(retryText);
      if (retryParsed) { outputText = retryText; parsed = retryParsed; provider = 'cloudflare-gemma-fast'; }
      else aiError = aiError || new Error('vision_parse_failed');
    } catch (error) {
      quotaExceeded = quotaExceeded || isAiQuotaError(error);
      aiError = aiError || error;
      console.error('Cloudflare Gemma vision retry failed', error);
    }
  }

  if (!outputText && quotaExceeded && !env.OPENAI_API_KEY) {
    return json({
      ok: false,
      code: 'ai_free_quota_exceeded',
      message: '무료 AI 한도를 초과했습니다. AI 인식이 일시 제한될 수 있으며, DB 직접 검색과 수동 선택은 계속 사용할 수 있습니다.',
    }, 429);
  }

  // Cloudflare AI 호출이 예외로 실패했고(quota 문제가 아니라 네트워크/모델 오류 등) OpenAI
  // 폴백 키도 없으면, 예전에는 여기서 그대로 ok:true + foods:[] 로 응답해서 "사진에 음식이
  // 없음"과 "AI 호출 자체가 실패함"을 클라이언트가 구분할 수 없었다. 이제는 명확한 실패
  // 응답을 돌려준다 — 화면에서 "다시 시도" 안내를 보여줄 수 있게.
  if (!outputText && aiError && !env.OPENAI_API_KEY) {
    return json({
      ok: false,
      code: 'vision_provider_error',
      message: '비전 분석 요청에 실패했습니다. 잠시 후 다시 시도해주세요.',
    }, 502);
  }

  const parsedFoods = Array.isArray(parsed?.foods) ? parsed.foods : [];
  // 2026-11-28: 기존에는 무료 모델이 "0개"를 찾았을 때만 유료(OpenAI)로 넘어갔음. 요청으로
  // "애매한 인식"도 정밀 재확인하게 넓힘 — 찾은 음식이 있어도 전부 confidence 0.6 미만이면
  // (사진 전체가 애매했던 경우) 한 번 더 확인함. 일부 항목 1개만 애매하고 나머지는 확실한
  // 경우까지 넘기면 비용이 커지므로, "전부 다 애매했던" 경우로만 한정함.
  const hasOnlyLowConfidenceFoods = parsedFoods.length > 0 && !parsedFoods.some((food) => Number(food?.confidence || 0) >= 0.6);

  if ((!parsedFoods.length || hasOnlyLowConfidenceFoods) && env.OPENAI_API_KEY) {
   try {
    const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.OPENAI_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: env.OPENAI_VISION_MODEL || 'gpt-4o-mini',
      // 2026-11-14: 위 Cloudflare 호출과 동일한 이유로 1100 → 2200 상향(15개 반환 대비).
      max_output_tokens: 2200,
      input: [
        {
          role: 'user',
          content: [
            {
              type: 'input_text',
              text: createRecognitionPrompt(),
            },
            { type: 'input_image', image_url: image, detail: 'low' },
          ],
        },
      ],
    }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('OpenAI vision request failed', response.status, errorText.slice(0, 500));
      if (response.status === 429) {
        return json({
          ok: false,
          code: 'ai_free_quota_exceeded',
          message: '무료 AI 한도를 초과했습니다. AI 인식이 일시 제한될 수 있으며, DB 직접 검색과 수동 선택은 계속 사용할 수 있습니다.',
        }, 429);
      }
      return json({ ok: false, code: 'vision_provider_error', message: '비전 분석 요청에 실패했습니다.' }, 502);
    }

    const payload = await response.json();
    outputText = extractOutputText(payload);
    parsed = parseJsonObject(outputText);
    provider = 'openai';
    if (!parsed) {
      return json({ ok: false, code: 'vision_parse_failed', message: '사진 분석 결과를 읽지 못했어요. 다시 시도하거나 직접 검색해 주세요.', meta: { provider, rawCount: 0, keptCount: 0, parseRetried, quotaExceeded } }, 502);
    }
   } catch (error) {
    console.error('OpenAI vision failed', error?.message || error);
    return json({ ok: false, code: 'vision_provider_error', message: '비전 분석 요청에 실패했습니다. 잠시 후 다시 시도해주세요.', meta: { provider: 'openai', rawCount: 0, keptCount: 0, parseRetried, quotaExceeded } }, 502);
   }
  }

  parsed = parsed || parseJsonObject(outputText);
  if (outputText && !parsed) {
    return json({ ok: false, code: 'vision_parse_failed', message: '사진 분석 결과를 읽지 못했어요. 다시 시도하거나 직접 검색해 주세요.', meta: { provider, rawCount: 0, keptCount: 0, parseRetried, quotaExceeded } }, 502);
  }
  rawCount = Array.isArray(parsed?.foods) ? parsed.foods.length : 0;
  const foods = normalizeVisionFoods(parsed?.foods, provider);
  return json({ ok: true, provider, foods, reason: String(parsed?.reason || '').slice(0, 200), meta: { provider, rawCount, keptCount: foods.length, parseRetried, quotaExceeded } });
}

function createRecognitionPrompt() {
  return [
    '각 음식의 사진 내 중심 위치를 position:{"x":0.5,"y":0.5}로 반환하세요. x는 왼쪽0~오른쪽1, y는 위0~아래1이며 위치가 불명확하면 null입니다.',
    '사진의 전경에서 실제로 보이는 음식, 반찬, 과일 또는 음료를 빠짐없이 각각 식별하세요.',
    '한식 한 상처럼 여러 그릇이나 반찬이 있으면 서로 다른 음식을 foods 배열의 별도 항목으로 최대 15가지까지, 보이는 음식은 가능한 한 빠짐없이 반환하세요.',
    '국, 찌개처럼 그릇에 담긴 국물 요리는 건더기 질감이나 국물 표면의 반사광을 과자 봉지·비닐 포장지로 착각하지 말고 조리된 국물 요리로 분류하세요.',
    '같은 종류의 과일이나 달걀처럼 낱개로 셀 수 있으면 한 항목으로 묶고 보이는 개수를 quantity에 정수로 기록하세요.',
    '도넛처럼 같은 음식이 여러 개면 겹치거나 일부 가려진 항목까지 보이는 개수를 직접 세고 quantity에 전체 개수를 기록하세요.',
    'estimatedGrams는 한 개 무게가 아니라 화면에 보이는 해당 음식 전체의 섭취 가능 중량 합계로 추정하세요. 양을 판단할 근거가 없으면 0을 반환하세요. 사진 추정은 실측값이 아닙니다.',
    'quantity를 판단할 수 없으면 0, 낱개는 unitLabel을 "개", 조각은 "조각", 그릇은 "그릇", 컵은 "컵"으로 기록하세요.',
    'foodType은 meal, sideDish, fruit, drink 중 하나로 분류하세요. 밥·면 등 주식은 meal, 반찬·국·찌개는 sideDish입니다.',
    '피자는 토핑 종류와 조각 수가 보이면 이름과 quantity에 반영하고, 확실하지 않은 브랜드나 메뉴명은 추측하지 마세요.',
    'confidence는 사진에서 직접 확인 가능한 근거만으로 보수적으로 부여하고, 비슷해 보인다는 이유만으로 0.85 이상을 주지 마세요.',
    '브랜드나 정확한 메뉴를 모르더라도 도넛, 햄버거, 김밥처럼 음식 종류가 보이면 일반 음식명과 0.4~0.75 confidence로 반드시 후보를 반환하세요. 일부만 보이거나 확신이 낮아도 음식으로 보이면 생략하지 말고 낮은 confidence로라도 반환하세요.',
    '제품 글자가 선명하면 제품명과 브랜드를 사용하고, 손·식기·테이블·배경은 제외하세요. 껍질·껍데기·뼈·꼭지 등 먹지 않는 부분은 음식 항목으로 반환하지 마세요.',
    '음식 자체가 전혀 보이지 않을 때만 foods를 빈 배열로 반환하세요. 설명이나 분석 과정은 출력하지 마세요.',
    '유사 사진 검색을 위해 englishName에는 일반적인 영어 음식명 또는 제품명을 짧게 기록하세요.',
    '같은 음식이 여러 그릇·조각으로 나뉘어 보이면 항목을 나누지 말고 하나로 합쳐 quantity와 estimatedGrams에 합계를 넣으세요. 서로 다른 음식만 별도 항목으로 반환하세요.',
    '비빔밥·볶음밥·덮밥·김밥·잡채·떡볶이·파스타처럼 한 그릇에 재료가 섞인 요리는 요리명 하나로만 반환하세요. 그 안에 든 밥·나물·고기·계란·채소·소스를 별도 항목으로 쪼개면 칼로리가 중복 계산됩니다. 재료가 별도 그릇에 따로 담겨 있을 때만 별도 항목으로 반환하세요.',
    '사진에 실제로 보이는 음식만 반환하세요. 한식 상차림에 보통 함께 나오는 반찬이라도 사진에 보이지 않으면 추가하지 마세요. 배경에 있거나 다른 사람 앞에 놓인 음식도 제외하세요. 보이는 음식의 정체가 애매한 경우에만 낮은 confidence로 반환하고, 보이지 않는 음식을 추측으로 만들지 마세요.',
    '고추장·간장·쌈장·케첩·마요네즈 같은 양념·소스는 별도 음식 항목으로 반환하지 마세요.',
    '같은 음식을 다른 이름으로 중복 반환하지 마세요(예: 불고기와 소불고기, 밥과 흰쌀밥은 각각 하나만).',
    'quantity가 2 이상이면 estimatedGrams는 1개 무게가 아니라 전체 합계여야 합니다. 낱개 음식(과일·계란·도넛 등)은 개당 무게에 개수를 곱한 값과 크게 어긋나지 않게 하세요.',
    '김치와 깍두기, 된장찌개와 김치찌개, 삶은 계란과 계란프라이처럼 비슷해 보이는 음식은 색·형태·그릇 근거가 있을 때만 구분하고, 근거가 약하면 더 일반적인 이름과 낮은 confidence로 반환하세요.',
    '반드시 JSON만 반환하세요: {"foods":[{"name":"한국어 음식명","englishName":"English food name","brand":"브랜드 또는 빈 문자열","confidence":0부터1,"estimatedGrams":숫자,"quantity":숫자,"unitLabel":"개","foodType":"fruit"}],"reason":"짧은 근거"}',
  ].join('\n');
}

function normalizeUnitLabel(value) {
  const unit = String(value || '').trim();
  return ['개', '조각', '그릇', '컵', '접시', '줌'].includes(unit) ? unit : '';
}

function normalizePosition(value) {
  if (!value || typeof value.x !== 'number' || typeof value.y !== 'number') return null;
  if (![value.x, value.y].every((coordinate) => Number.isFinite(coordinate) && coordinate >= 0 && coordinate <= 1)) return null;
  return { x: value.x, y: value.y };
}

function normalizeFoodType(value) {
  const type = String(value || '').trim();
  return ['meal', 'sideDish', 'fruit', 'drink'].includes(type) ? type : '';
}

function extractOutputText(payload) {
  return (payload?.output || [])
    .flatMap((item) => item?.content || [])
    .filter((item) => item?.type === 'output_text')
    .map((item) => item?.text || '')
    .join('\n');
}

function extractWorkersAiText(payload) {
  if (typeof payload === 'string') return payload;
  if (typeof payload?.result === 'string') return payload.result;
  if (typeof payload?.result?.answer === 'string') return payload.result.answer;
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((item) => item?.text || item?.content || '').join('\n');
  }
  return String(payload?.answer || payload?.caption || payload?.response || payload?.result || payload?.description || payload?.output_text || '');
}

function parseJsonObject(text) {
  const cleaned = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}

function isAiQuotaError(error) {
  const status = Number(error?.status || error?.statusCode || error?.cause?.status || 0);
  const message = String(error?.message || error?.cause?.message || error || '').toLowerCase();
  return status === 429 || /quota|rate.?limit|daily.?limit|neurons?|exceeded|too many requests|10006/.test(message);
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: jsonHeaders });
}

const NON_EDIBLE_TERMS = ['껍질', '껍데기', '뼈', '꼭지', '포장지', '비닐', '접시', '그릇', '수저', '젓가락', '빨대'];
// 비가식 단어가 들어 있어도 실제 음식인 이름 (뼈해장국 등). 클라이언트 foodMatching.js와 같은 예외.
const EDIBLE_NAME_EXCEPTIONS = ['뼈해장국', '씨앗호떡', '포장마차', '뼈없는', '껍질째'];
function isNonEdibleFoodName(name) {
  const normalized = String(name || '').replace(/\s/g, '');
  if (EDIBLE_NAME_EXCEPTIONS.some((term) => normalized.includes(term))) return false;
  return NON_EDIBLE_TERMS.some((term) => normalized.includes(term));
}

// 같은 음식의 다른 이름. 시범 측정(2026-12-22)에서 불고기/소불고기, 밥/흰쌀밥이
// 별도 항목으로 와서 중복 계산될 뻔했다. 병합 키를 대표 이름으로 통일한다.
const VISION_NAME_ALIASES = {
  소불고기: '불고기',
  흰쌀밥: '밥',
  쌀밥: '밥',
  공기밥: '밥',
  배추김치: '김치',
  달걀프라이: '계란프라이',
  달걀후라이: '계란프라이',
  계란후라이: '계란프라이',
};

function cleanedVisionName(name) {
  return String(name || '').toLowerCase().normalize('NFKC').replace(/[^0-9a-z가-힣]/g, '').replace(/달걀/g, '계란');
}

function canonicalVisionName(name) {
  const cleaned = cleanedVisionName(name);
  return VISION_NAME_ALIASES[cleaned] || cleaned;
}

function normalizeVisionNameKey(name, brand) {
  return `${String(brand || '').trim().toLowerCase()}|${canonicalVisionName(name)}`;
}

// 양념·소스는 음식 항목이 아니라 재료다. 다른 음식과 함께 오면 버리고,
// 그것만 찍힌 사진이면 남긴다(사용자가 직접 확인할 수 있게).
const CONDIMENT_NAMES = new Set(['고추장', '초고추장', '간장', '쌈장', '된장', '케첩', '마요네즈', '참기름', '들기름', '소금', '설탕']);

// 한 그릇에 재료가 섞인 요리. 모델이 요리명과 재료를 같이 반환하면 재료 쪽을 버려
// 칼로리 이중계산을 막는다. 재료 패턴은 대표 이름 기준 부분 일치로 본다.
const COMPOSITE_DISHES = [
  { dish: '비빔밥', components: ['밥', '불고기', '계란', '나물', '무침', '당근', '시금치', '콩나물', '버섯', '애호박', '오이', '고추장', '고사리', '도라지', '김가루', '소고기', '닭고기'] },
  { dish: '볶음밥', components: ['밥', '계란', '햄', '새우', '당근', '양파', '완두콩', '옥수수', '파'] },
  { dish: '덮밥', components: ['밥', '계란', '양파', '소고기', '닭고기', '돼지고기', '새우', '불고기'] },
  { dish: '오므라이스', components: ['밥', '계란', '케첩', '햄', '양파', '당근'] },
  { dish: '카레라이스', components: ['밥', '감자', '당근', '양파', '소고기', '돼지고기'] },
  { dish: '짜장밥', components: ['밥', '감자', '양파', '돼지고기'] },
  { dish: '김밥', components: ['밥', '김', '단무지', '햄', '계란', '시금치', '당근', '우엉', '맛살', '어묵', '참치', '치즈'] },
  { dish: '잡채', components: ['당면', '시금치', '당근', '양파', '버섯', '소고기', '계란', '파프리카'] },
  { dish: '떡볶이', components: ['떡', '어묵', '양배추', '파', '계란'] },
  { dish: '파스타', components: ['면', '스파게티', '소스', '토마토', '치즈', '새우', '베이컨', '마늘'] },
  { dish: '스파게티', components: ['면', '파스타', '소스', '토마토', '치즈', '새우', '베이컨', '마늘'] },
];

function isComponentOf(food, composite) {
  const name = canonicalVisionName(food.name);
  if (name.includes(composite.dish)) return false;
  // 한 글자 재료(김·파·떡·면)는 김치·파스타처럼 다른 음식에 걸리지 않게 정확 일치만 본다.
  return composite.components.some((term) => name === term || (term.length > 1 && name.includes(term)));
}

// 혼합 요리의 재료 분해를 억제한다.
// - 요리명에 밥이 든 요리(비빔밥·볶음밥·덮밥·김밥 등) 옆의 맨밥은 항상 재료로 본다.
// - 그 외 재료는 2개 이상 같이 왔을 때만 분해 패턴으로 보고 버린다. 재료 하나만
//   같이 온 경우는 별도 반찬일 수 있어 남긴다(사용자가 확인·삭제 가능).
function suppressCompositeComponents(foods) {
  let result = foods;
  for (const composite of COMPOSITE_DISHES) {
    const dishItem = result.find((food) => canonicalVisionName(food.name).includes(composite.dish));
    if (!dishItem) continue;
    const components = result.filter((food) => food !== dishItem && isComponentOf(food, composite));
    if (!components.length) continue;
    const riceOnly = composite.dish.includes('밥');
    const droppable = components.filter((food) => canonicalVisionName(food.name) === '밥');
    const rest = components.filter((food) => canonicalVisionName(food.name) !== '밥');
    const drop = new Set(riceOnly ? droppable : []);
    if (components.length >= 2) rest.forEach((food) => drop.add(food));
    if (drop.size) result = result.filter((food) => !drop.has(food));
  }
  return result;
}

// 모델 원본 foods를 정리한다: 중복 병합, 신뢰도순 정렬, 수량-중량 모순 완화.
// 모든 후보는 어차피 사람이 확인해야 저장되므로, 여기서 버리는 건 명백한 중복·비가식뿐이다.
export function normalizeVisionFoods(rawFoods, provider = '') {
  const maxConfidence = String(provider).startsWith('cloudflare-gemma') ? 0.82 : 1;
  const mapped = (Array.isArray(rawFoods) ? rawFoods : [])
    .map((food) => ({
      name: String(food?.name || '').trim(),
      brand: String(food?.brand || '').trim(),
      englishName: String(food?.englishName || '').trim().slice(0, 100),
      confidence: Math.min(maxConfidence, clamp(Number(food?.confidence || 0), 0, 1)),
      estimatedGrams: clamp(Number(food?.estimatedGrams || 0), 0, 5000),
      quantity: clamp(Math.round(Number(food?.quantity || 0)), 0, 100),
      unitLabel: normalizeUnitLabel(food?.unitLabel),
      foodType: normalizeFoodType(food?.foodType),
      position: normalizePosition(food?.position),
    }))
    // 문턱 0.4 유지: 후보는 사람이 확인·수정해야 저장되므로 낮춰도 잘못된 값이 그대로 저장되지 않는다.
    .filter((food) => food.name && food.confidence >= 0.4 && !isNonEdibleFoodName(food.name));

  const byKey = new Map();
  for (const food of mapped) {
    const key = normalizeVisionNameKey(food.name, food.brand);
    const existing = byKey.get(key);
    if (!existing) { byKey.set(key, { ...food }); continue; }
    // 같은 음식이 두 항목으로 쪼개져 오면 합친다 (반찬 그릇이 여러 개인 경우 등).
    existing.quantity = clamp(existing.quantity + food.quantity, 0, 100);
    existing.estimatedGrams = clamp(existing.estimatedGrams + food.estimatedGrams, 0, 5000);
    existing.confidence = Math.max(existing.confidence, food.confidence);
    existing.position = existing.position || food.position;
    // 소불고기+불고기처럼 별칭으로 합쳐지면 대표 이름(불고기)을 표시명으로 남긴다.
    if (VISION_NAME_ALIASES[cleanedVisionName(existing.name)] && !VISION_NAME_ALIASES[cleanedVisionName(food.name)]) {
      existing.name = food.name;
    }
    existing.englishName = existing.englishName || food.englishName;
    existing.unitLabel = existing.unitLabel || food.unitLabel;
    existing.foodType = existing.foodType || food.foodType;
  }

  const merged = [...byKey.values()];
  // 양념·소스는 다른 음식이 있을 때만 버린다. 혼합 요리 재료 분해도 여기서 억제한다.
  const withoutCondiments = merged.length > 1
    ? merged.filter((food) => !CONDIMENT_NAMES.has(canonicalVisionName(food.name)))
    : merged;
  return suppressCompositeComponents(withoutCondiments)
    .map((food) => {
      // 수량은 많은데 전체 중량이 개당 5g도 안 되면 1개 무게를 합계로 잘못 준 경우로 보고
      // 중량을 비워(0) 클라이언트가 표준 분량으로 대체하게 한다. 틀린 숫자를 그대로 쓰지 않는다.
      if (food.quantity >= 2 && food.estimatedGrams > 0 && food.estimatedGrams / food.quantity < 5) {
        return { ...food, estimatedGrams: 0 };
      }
      return food;
    })
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 15);
}
