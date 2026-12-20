-- 익명 인식 이벤트 + 직접 등록 음식 검토 큐 (2026-12-20)
-- 운영 DB 적용은 별도 승인 후에만 한다. 이 파일만으로는 아무것도 바뀌지 않는다.
-- 사진·회원 이름·회원/기기 식별자 컬럼을 두지 않는다.

CREATE TABLE IF NOT EXISTS recognition_events (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  recognized_name TEXT NOT NULL DEFAULT '',
  confirmed_name TEXT NOT NULL DEFAULT '',
  confidence REAL NOT NULL DEFAULT 0,
  provider TEXT NOT NULL DEFAULT 'unknown',
  corrected INTEGER NOT NULL DEFAULT 0,
  source_kind TEXT NOT NULL DEFAULT 'unknown'
);

CREATE INDEX IF NOT EXISTS idx_recognition_events_created_at
  ON recognition_events(created_at);

CREATE INDEX IF NOT EXISTS idx_recognition_events_pair
  ON recognition_events(recognized_name, confirmed_name);

CREATE TABLE IF NOT EXISTS custom_food_review_queue (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  food_name TEXT NOT NULL,
  serving_amount REAL NOT NULL,
  serving_unit TEXT NOT NULL DEFAULT 'g',
  calories_kcal REAL NOT NULL,
  carbohydrates_g REAL,
  protein_g REAL,
  fat_g REAL,
  status TEXT NOT NULL DEFAULT 'pending'
);

CREATE INDEX IF NOT EXISTS idx_custom_food_review_queue_name
  ON custom_food_review_queue(food_name, serving_amount, serving_unit, status);
