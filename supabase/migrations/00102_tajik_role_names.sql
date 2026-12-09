-- ============================================================================
-- 00102: The roles under their Tajik names, and the first administrator under
-- a name of the school's own.
-- ============================================================================
-- The first school was seeded with roles named in Russian ("Администратор",
-- "Завуч") and its first account as "Super Admin", and the header of every
-- page showed them. The roles get the names the rest of the portal uses —
-- омӯзгор, not муаллим — in all three languages; only the seeded names are
-- touched, so a name the school chose itself stays.

UPDATE public.roles SET name_tg = 'Маъмур', name_ru = 'Администратор', name_en = 'Administrator'
WHERE slug = 'admin' AND is_system AND name_tg IN ('Администратор', 'Маъмури мактаб');

UPDATE public.roles SET name_tg = 'Муовини директор', name_ru = 'Заместитель директора', name_en = 'Deputy director'
WHERE slug = 'vice_principal' AND is_system AND name_tg IN ('Завуч', 'Муовини директор');

UPDATE public.roles SET name_tg = 'Омӯзгор', name_ru = 'Учитель', name_en = 'Teacher'
WHERE slug = 'teacher' AND is_system AND name_tg = 'Муаллим';

UPDATE public.roles SET name_tg = 'Волид', name_ru = 'Родитель', name_en = 'Parent'
WHERE slug = 'parent' AND is_system AND name_tg = 'Волидайн';

-- The seeded first account, if nobody has named it since.
UPDATE public.users SET first_name = 'Маъмури', last_name = 'мактаб'
WHERE first_name = 'Super' AND last_name = 'Admin';
