-- The board of a whiteboard answer, apart from answers so answer lists stay small.
CREATE TABLE answer_boards (
  answer_id TEXT PRIMARY KEY REFERENCES answers (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  scene TEXT NOT NULL, -- JSON { elements } (Excalidraw)
  created_at TEXT NOT NULL -- ISO
);
CREATE INDEX answer_boards_user ON answer_boards (user_id);
