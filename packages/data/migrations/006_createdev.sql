CREATE TABLE Developers(
  dev_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL
)