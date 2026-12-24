create table models (
  id integer primary key,
  -- The archive's definition as JSON. Another definition of the same name is
  -- another model, so importing never changes how other notes look.
  definition text not null unique
) strict;

-- Fields and tags are JSON, because a note is always read and written whole.
create table notes (
  id integer primary key,
  -- Identifies the note outside this file, for example on another device.
  uuid text not null unique default (lower(hex(randomblob(16)))),
  model_id integer not null references models (id),
  fields text not null,
  tags text not null,
  -- Where the note came from. It is not an identity of ours.
  anki_note_id integer unique,
  -- When the archive it was last taken from was created, in seconds.
  archived_at integer not null
) strict;

create table cards (
  id integer primary key,
  note_id integer not null references notes (id),
  ord integer not null,
  deck text not null,
  -- 1 when the last archive with the note no longer had this card.
  hidden integer not null default 0,
  -- Counts answers, so that an answer to an old state is refused.
  version integer not null default 0,
  state text not null default 'new',
  step integer not null default 0,
  due_at integer not null default 0,
  due_day integer not null default 0,
  last_day integer not null default 0,
  lapses integer not null default 0,
  stability real,
  difficulty real,
  stability_fast real,
  unique (note_id, ord)
) strict;

-- Never changed, so that the state of a card can be computed again.
create table reviews (
  -- Chosen by the caller, so that a repeated request counts once.
  id text primary key,
  card_id integer not null references cards (id),
  rating integer not null check (rating between 1 and 4),
  reviewed_at integer not null,
  day integer not null,
  taken_ms integer not null,
  state_before text not null,
  scheduler text not null
) strict;
create index reviews_by_day on reviews (day, card_id);

create table files (
  sha256 text primary key,
  content blob not null
) strict;

-- Per note, so that two decks may use one name for different files.
create table note_files (
  note_id integer not null references notes (id),
  name text not null,
  sha256 text not null references files (sha256),
  primary key (note_id, name)
) strict, without rowid;
create index note_files_by_file on note_files (sha256);
