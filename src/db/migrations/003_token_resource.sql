-- Additive: record the RFC 8707 resource indicator a grant was issued for (NULL = none given, treated as canonical).
ALTER TABLE auth_requests ADD COLUMN resource TEXT;
ALTER TABLE auth_codes ADD COLUMN resource TEXT;
ALTER TABLE access_tokens ADD COLUMN resource TEXT;
