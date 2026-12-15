-- ============================================================================
-- Karya LOCAL/DEV ONLY Seed Data (Sample Bank Accounts for Local Testing)
-- ============================================================================
-- WARNING: NEVER run this file against a Production Supabase database.
-- Placeholder RIB numbers below are strictly for local UI and SQL testing.
-- ============================================================================
BEGIN;

INSERT INTO public.platform_banks (code, short_name, display_name_ar, account_holder_name, rib, sort_order) VALUES
    ('AL_BARID', 'AL BARID', 'البريد بنك', 'Karya Platform SARL (DEV)', '350 810 0000000000001234 45', 1),
    ('CHAABI',   'CHAABI',   'البنك الشعبي', 'Karya Platform SARL (DEV)', '101 780 2111100000005678 12', 2),
    ('CIH',      'CIH',      'CIH Bank',     'Karya Platform SARL (DEV)', '230 780 0000000000009012 34', 3),
    ('TIJJARI',  'TIJJARI',  'التجاري وفا بنك', 'Karya Platform SARL (DEV)', '007 780 0000000000003456 78', 4),
    ('BMCE',     'BMCE',     'Bank of Africa', 'Karya Platform SARL (DEV)', '011 780 0000000000007890 91', 5),
    ('CASHPLUS', 'CASHPLUS', 'كاش بلوس',     'Karya Platform SARL (DEV)', '840 780 0000000000004321 65', 6)
ON CONFLICT (code) DO NOTHING;

COMMIT;
