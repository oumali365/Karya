-- ============================================================================
-- Karya Production-Safe Reference Seed (Idempotent Initial Reference Data)
-- ============================================================================
-- Contains ONLY non-secret, non-dummy reference data safe for a clean DB:
--   1. Moroccan cities (public.cities)
--   2. Platform policy defaults (public.platform_settings)
--   3. Central economic car catalog (public.car_catalog)
--
-- IMPORTANT:
-- - NEVER seed fake platform_banks RIBs or demo admin accounts here.
-- - For local development demo bank accounts, run `supabase/seed.dev.sql`.
-- - For production platform banks, configure real verified RIBs from Admin Console.
-- ============================================================================
BEGIN;

INSERT INTO public.cities (slug, name_ar, name_fr, latitude, longitude) VALUES
    ('casablanca', 'الدار البيضاء', 'Casablanca', 33.5731, -7.5898),
    ('rabat', 'الرباط', 'Rabat', 34.0209, -6.8416),
    ('marrakech', 'مراكش', 'Marrakech', 31.6295, -7.9811),
    ('agadir', 'أكادير', 'Agadir', 30.4278, -9.5981),
    ('tangier', 'طنجة', 'Tangier', 35.7595, -5.8340),
    ('fes', 'فاس', 'Fès', 34.0181, -5.0078),
    ('meknes', 'مكناس', 'Meknès', 33.8935, -5.5473),
    ('oujda', 'وجدة', 'Oujda', 34.6814, -1.9086),
    ('kenitra', 'القنيطرة', 'Kénitra', 34.2610, -6.5802),
    ('tetouan', 'تطوان', 'Tétouan', 35.5889, -5.3626),
    ('essaouira', 'الصويرة', 'Essaouira', 31.5085, -9.7595),
    ('nador', 'الناظور', 'Nador', 35.1681, -2.9335)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO public.platform_settings (id, min_license_years, allow_check_guarantee, max_deposit_amount, default_commission_rate)
VALUES (1, 2, false, 3000, 0.1000)
ON CONFLICT (id) DO NOTHING;

-- image_url remains NULL by default so the frontend resolves each model to its
-- hashed Vite bundle asset via resolveCatalogImage() without storing stale build paths.
-- Admins can optionally override any model with a verified HTTPS Storage/CDN URL.
INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission, image_url) VALUES
    ('Dacia', 'Sandero Stepway', 'Économique', 5, 'diesel', 'manual', NULL),
    ('Dacia', 'Logan', 'Économique', 5, 'diesel', 'manual', NULL),
    ('Dacia', 'Duster', 'SUV Économique', 5, 'diesel', 'manual', NULL),
    ('Renault', 'Clio 5', 'Économique', 5, 'diesel', 'manual', NULL),
    ('Renault', 'Megane 4', 'Berline Économique', 5, 'diesel', 'automatic', NULL),
    ('Peugeot', '208', 'Économique', 5, 'essence', 'manual', NULL),
    ('Peugeot', '301', 'Économique', 5, 'diesel', 'manual', NULL),
    ('Ford', 'Fiesta', 'Économique', 5, 'diesel', 'manual', NULL),
    ('Ford', 'Focus', 'Berline Économique', 5, 'diesel', 'manual', NULL),
    ('Hyundai', 'i10', 'Citadine', 5, 'essence', 'manual', NULL),
    ('Hyundai', 'i20', 'Économique', 5, 'essence', 'automatic', NULL),
    ('Citroën', 'C3', 'Économique', 5, 'diesel', 'manual', NULL),
    ('Fiat', '500', 'Citadine', 4, 'essence', 'manual', NULL),
    ('Volkswagen', 'Polo', 'Économique', 5, 'diesel', 'manual', NULL),
    ('Volkswagen', 'Golf 8', 'Berline Économique', 5, 'diesel', 'automatic', NULL)
ON CONFLICT DO NOTHING;

COMMIT;
