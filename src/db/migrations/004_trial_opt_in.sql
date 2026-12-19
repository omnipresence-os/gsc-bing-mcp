-- Additive: when the consent page's optional Omnipresence trial box was ticked (NULL = not ticked).
ALTER TABLE auth_requests ADD COLUMN trial_terms_accepted_at TIMESTAMPTZ;
