ALTER TABLE llm_call_log
  DROP COLUMN cached_tokens,
  DROP COLUMN output_tokens,
  DROP COLUMN input_tokens;
