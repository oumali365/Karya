import type { CatalogCar, FuelType, PlatformBank, TransmissionType } from '../types/karya';
import heroMoroccoDrive from '../assets/images/hero_morocco_drive_1794682738472.jpg';
import carDaciaDuster from '../assets/images/car_dacia_duster_1794682738207.jpg';
import carRenaultClio from '../assets/images/car_renault_clio_1794682738372.jpg';
import carPeugeot208 from '../assets/images/car_peugeot_208_1794682740248.jpg';
import carHyundaiTucson from '../assets/images/car_hyundai_tucson_1794765025832.jpg';
import carVwGolf from '../assets/images/car_vw_golf_1794765027161.jpg';

export const HERO_IMAGE_URL = heroMoroccoDrive;
const DEFAULT_CAR_IMAGE_URL = carRenaultClio;

export const KNOWN_ECONOMIC_BRANDS: string[] = [
  'Dacia',
  'Renault',
  'Peugeot',
  'Citroën',
  'Ford',
  'Hyundai',
  'Fiat',
  'Volkswagen',
  'Kia',
  'Opel',
  'Toyota',
];

const BUNDLED_CAR_ASSETS = new Set<string>([
  carDaciaDuster,
  carRenaultClio,
  carPeugeot208,
  carHyundaiTucson,
  carVwGolf,
]);

export function getModelFallbackImage(brand: string, model: string): string {
  const key = `${brand} ${model}`.toLowerCase();
  if (key.includes('duster') || key.includes('sandero') || key.includes('logan') || key.includes('dacia')) {
    return carDaciaDuster;
  }
  if (key.includes('tucson') || key.includes('hyundai')) {
    return key.includes('i10') ? carPeugeot208 : carHyundaiTucson;
  }
  if (
    key.includes('clio') ||
    key.includes('megane') ||
    key.includes('renault') ||
    key.includes('toyota') ||
    key.includes('kia')
  ) {
    return carRenaultClio;
  }
  if (
    key.includes('208') ||
    key.includes('301') ||
    key.includes('peugeot') ||
    key.includes('c3') ||
    key.includes('citro') ||
    key.includes('fiat') ||
    key.includes('500')
  ) {
    return carPeugeot208;
  }
  if (
    key.includes('golf') ||
    key.includes('polo') ||
    key.includes('volkswagen') ||
    key.includes('vw') ||
    key.includes('ford') ||
    key.includes('fiesta') ||
    key.includes('focus') ||
    key.includes('opel')
  ) {
    return carVwGolf;
  }
  return DEFAULT_CAR_IMAGE_URL;
}

/**
 * يربط كل موديل في قاعدة البيانات بصورة مرجعية عالية الجودة عند غياب رابط صالح
 */
export function resolveCatalogImage(brand: string, model: string, explicitUrl?: string | null): string {
  const clean = explicitUrl?.trim();
  const fallback = getModelFallbackImage(brand, model);

  if (!clean) return fallback;

  if (BUNDLED_CAR_ASSETS.has(clean)) {
    return clean;
  }

  // Ignore stale dev/build Vite paths persisted in DB from previous builds
  if (clean.startsWith('/src/assets/') || clean.startsWith('/assets/')) {
    return fallback;
  }

  if (
    clean.startsWith('https://') ||
    clean.startsWith('http://') ||
    clean.startsWith('data:image/') ||
    clean.startsWith('blob:')
  ) {
    return clean;
  }

  return fallback;
}

export function mapCatalogRow(row: Record<string, any>): CatalogCar {
  const brand = String(row.brand || '');
  const model = String(row.model || '');
  return {
    id: String(row.id),
    brand,
    model,
    category: String(row.category || 'Économique'),
    seats: Number(row.seats ?? 5),
    default_fuel: (row.default_fuel as FuelType) || 'diesel',
    default_transmission: (row.default_transmission as TransmissionType) || 'manual',
    image_url: resolveCatalogImage(brand, model, row.image_url),
    created_at: row.created_at ? String(row.created_at) : undefined,
  };
}

export const STARTER_BANKS: PlatformBank[] = [
  {
    id: 'bank-al-barid',
    code: 'AL_BARID',
    short_name: 'AL BARID',
    display_name_ar: 'البريد بنك',
    account_holder_name: 'Karya Platform SARL',
    rib: '350 810 0000000000001234 45',
    sort_order: 1,
    is_active: true,
  },
  {
    id: 'bank-chaabi',
    code: 'CHAABI',
    short_name: 'CHAABI',
    display_name_ar: 'البنك الشعبي',
    account_holder_name: 'Karya Platform SARL',
    rib: '101 780 2111100000005678 12',
    sort_order: 2,
    is_active: true,
  },
  {
    id: 'bank-cih',
    code: 'CIH',
    short_name: 'CIH',
    display_name_ar: 'CIH Bank',
    account_holder_name: 'Karya Platform SARL',
    rib: '230 780 0000000000009012 34',
    sort_order: 3,
    is_active: true,
  },
  {
    id: 'bank-tijjari',
    code: 'TIJJARI',
    short_name: 'TIJJARI',
    display_name_ar: 'التجاري وفا بنك',
    account_holder_name: 'Karya Platform SARL',
    rib: '007 780 0000000000003456 78',
    sort_order: 4,
    is_active: true,
  },
  {
    id: 'bank-bmce',
    code: 'BMCE',
    short_name: 'BMCE',
    display_name_ar: 'Bank of Africa',
    account_holder_name: 'Karya Platform SARL',
    rib: '011 780 0000000000007890 91',
    sort_order: 5,
    is_active: true,
  },
  {
    id: 'bank-cashplus',
    code: 'CASHPLUS',
    short_name: 'CASHPLUS',
    display_name_ar: 'كاش بلوس',
    account_holder_name: 'Karya Platform SARL',
    rib: '840 780 0000000000004321 65',
    sort_order: 6,
    is_active: true,
  },
];

