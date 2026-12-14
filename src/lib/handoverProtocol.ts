/**
 * محضر فحص وتسليم السيارة الرقمي المشترك — منصة كَريا
 * Mutual Digital Vehicle Handover & Return Protocol
 *
 * يوفر ثوابت وقواعد الفحص الميداني المعتمد (7 نقاط فحص)،
 * وحساب المسافة المقطوعة (كيلومترات)، ومقارنة مستويات الوقود بين التسليم والإرجاع.
 */

import { HandoverChecklistSnapshot } from '../types/karya';

export interface HandoverInspectionItemDef {
  id: string;
  title: string;
  hint: string;
  category: 'vehicle_condition' | 'equipment' | 'legal' | 'meter_fuel';
}

export const HANDOVER_INSPECTION_ITEMS: readonly HandoverInspectionItemDef[] = [
  {
    id: 'exterior_glass',
    title: 'الهيكل الخارجي، الطلاء والزجاج',
    hint: 'فحص الصدامات، الأبواب، السقف، المرايا والزجاج الأمامي/الخلفي والتأكد من خلوها من صدمات أو خدوش جديدة.',
    category: 'vehicle_condition',
  },
  {
    id: 'tires_spare',
    title: 'حالة الإطارات والعجلة الاحتياطية',
    hint: 'التأكد من سلامة الإطارات الأربعة وضغط الهواء، وتوفر العجلة الاحتياطية ومفتاح البراغي والرافعة (Cric).',
    category: 'equipment',
  },
  {
    id: 'lights_ac',
    title: 'المصابيح، الإشارات ونظام التكييف',
    hint: 'فحص الأضواء الأمامية والخلفية، أضواء الفرامل، إشارات الانعطاف، ومسّاحات الزجاج مع تجربة التكييف.',
    category: 'vehicle_condition',
  },
  {
    id: 'car_papers',
    title: 'الوثائق القانونية للسيارة',
    hint: 'وجود أصل أو نسخة مصادقة من البطاقة الرمادية، شهادة التأمين التجاري سارية الصلاحية، والفحص التقني (Visite Technique).',
    category: 'legal',
  },
  {
    id: 'safety_kit',
    title: 'تجهيزات السلامة القانونية',
    hint: 'توفر مثلث التنبيه العاكس للضوء، وسترة الأمان الفسفورية، ومطفأة الحريق داخل مقصورة أو صندوق السيارة.',
    category: 'equipment',
  },
  {
    id: 'contract_docs',
    title: 'العقد الرسمي والتحقق من الهوية',
    hint: 'مطابقة هوية السائق ورخصة السياقة (أقدمية سنتين على الأقل)، وتوقيع عقد الكراء الورقي واستلام وصل الحجز.',
    category: 'legal',
  },
  {
    id: 'fuel_remaining_pay',
    title: 'تثبيت عداد الكيلومترات ومستوى الوقود',
    hint: 'تسجيل قراءة العداد الفعلية ومستوى الوقود بالتراضي بين الوكالة والزبون، وتأكيد تسوية الدفعة المتبقية (90%).',
    category: 'meter_fuel',
  },
] as const;

export type FuelLevelValue = '1/4' | '1/2' | '3/4' | '4/4';

export const FUEL_LEVEL_OPTIONS: readonly { value: FuelLevelValue; label: string }[] = [
  { value: '1/4', label: 'ربع الخزان (1/4)' },
  { value: '1/2', label: 'نصف الخزان (1/2)' },
  { value: '3/4', label: 'ثلاثة أرباع الخزان (3/4)' },
  { value: '4/4', label: 'خزان ممتلئ (4/4)' },
] as const;

export function formatFuelLevelAr(level?: string | null): string {
  if (!level) return 'غير محدد';
  const found = FUEL_LEVEL_OPTIONS.find((opt) => opt.value === level);
  return found ? found.label : level;
}

export interface MileageCalculationResult {
  startKm: number | null;
  endKm: number | null;
  distanceKm: number | null;
  isValid: boolean;
  warning?: string;
}

export function calculateHandoverMileage(
  deliveryKmStr?: string | null,
  returnKmStr?: string | null,
): MileageCalculationResult {
  const parseKm = (val?: string | null): number | null => {
    if (!val || typeof val !== 'string') return null;
    const cleaned = val.replace(/[^0-9.]/g, '').trim();
    if (!cleaned) return null;
    const num = parseFloat(cleaned);
    return isNaN(num) || num < 0 ? null : Math.round(num);
  };

  const startKm = parseKm(deliveryKmStr);
  const endKm = parseKm(returnKmStr);

  if (startKm === null || endKm === null) {
    return {
      startKm,
      endKm,
      distanceKm: null,
      isValid: false,
      warning:
        startKm === null && endKm === null
          ? 'لم يتم تسجيل قراءة العداد في المحضرين'
          : startKm === null
            ? 'قراءة عداد التسليم غير مسجلة'
            : 'قراءة عداد الإرجاع غير مسجلة',
    };
  }

  if (endKm < startKm) {
    return {
      startKm,
      endKm,
      distanceKm: null,
      isValid: false,
      warning: `قراءة عداد الإرجاع (${endKm.toLocaleString('ar-MA')} كم) أقل من قراءة التسليم (${startKm.toLocaleString('ar-MA')} كم). يرجى مراجعة القراءات.`,
    };
  }

  return {
    startKm,
    endKm,
    distanceKm: endKm - startKm,
    isValid: true,
  };
}

export interface FuelComparisonResult {
  startLevel: FuelLevelValue | null;
  endLevel: FuelLevelValue | null;
  status: 'match' | 'deficit' | 'surplus' | 'unknown';
  labelAr: string;
}

const FUEL_RANK: Record<FuelLevelValue, number> = {
  '1/4': 1,
  '1/2': 2,
  '3/4': 3,
  '4/4': 4,
};

export function compareHandoverFuel(
  deliveryFuel?: string | null,
  returnFuel?: string | null,
): FuelComparisonResult {
  const start = (deliveryFuel as FuelLevelValue) || null;
  const end = (returnFuel as FuelLevelValue) || null;

  if (!start || !end || !FUEL_RANK[start] || !FUEL_RANK[end]) {
    return {
      startLevel: start,
      endLevel: end,
      status: 'unknown',
      labelAr: 'مقارنة الوقود غير مكتملة',
    };
  }

  const diff = FUEL_RANK[end] - FUEL_RANK[start];
  if (diff === 0) {
    return {
      startLevel: start,
      endLevel: end,
      status: 'match',
      labelAr: 'مستوى الوقود مطابق لمستوى التسليم',
    };
  } else if (diff < 0) {
    return {
      startLevel: start,
      endLevel: end,
      status: 'deficit',
      labelAr: `نقص في الوقود مقارنة بالتسليم (${formatFuelLevelAr(end)} مقابل ${formatFuelLevelAr(start)})`,
    };
  } else {
    return {
      startLevel: start,
      endLevel: end,
      status: 'surplus',
      labelAr: `زيادة في الوقود لصالح الزبون (${formatFuelLevelAr(end)} مقابل ${formatFuelLevelAr(start)})`,
    };
  }
}

export function isHandoverChecklistEmpty(checklist?: HandoverChecklistSnapshot | null): boolean {
  if (!checklist) return true;
  const hasOdometer = Boolean(checklist.odometerKm && checklist.odometerKm.trim());
  const hasFuel = Boolean(checklist.fuelLevel);
  const hasNotes = Boolean(checklist.notes && checklist.notes.trim());
  const hasChecked = Array.isArray(checklist.checkedIds) && checklist.checkedIds.length > 0;
  return !hasOdometer && !hasFuel && !hasNotes && !hasChecked;
}

export function getChecklistItemsStatus(checkedIds: string[] = []): {
  checkedCount: number;
  totalCount: number;
  percentage: number;
  isAllChecked: boolean;
} {
  const totalCount = HANDOVER_INSPECTION_ITEMS.length;
  const checkedSet = new Set(checkedIds);
  const checkedCount = HANDOVER_INSPECTION_ITEMS.filter((item) => checkedSet.has(item.id)).length;
  const percentage = Math.round((checkedCount / totalCount) * 100);
  return {
    checkedCount,
    totalCount,
    percentage,
    isAllChecked: checkedCount === totalCount,
  };
}
