-- =====================================================================
-- 0134_llm_call_tokens.up.sql
-- Real token counts per model call (owner, 2026-12-06: "AI expenses are
-- creeping up"). input_chars was the only size measure, and for a vision call
-- it counted base64 bytes — 5 MB a call that said nothing about what it cost.
-- The providers report usage with every answer; this keeps it. NULL means the
-- provider didn't say (a local model, an older row).
-- cached_tokens is the part of input_tokens billed at the cached rate;
-- output_tokens includes thinking, which is billed as output.
-- =====================================================================
ALTER TABLE llm_call_log
  ADD COLUMN input_tokens INT UNSIGNED NULL AFTER output_chars,
  ADD COLUMN output_tokens INT UNSIGNED NULL AFTER input_tokens,
  ADD COLUMN cached_tokens INT UNSIGNED NULL AFTER output_tokens;
