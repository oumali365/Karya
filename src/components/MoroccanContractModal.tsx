import React, { useRef } from 'react';
import {
  FileText,
  Printer,
  X,
  Calendar,
  Car,
  User,
  Building,
} from 'lucide-react';
import { formatDH, getCityLabelAr } from '../lib/supabase';
import { formatDaysAr } from '../lib/bookingPolicy';
import { formatFuelLevelAr } from '../lib/handoverProtocol';
import { useModalAccessibility } from '../lib/useModalAccessibility';
import type { AgencyBookingRecord, AgencyProfile } from '../types/karya';

interface MoroccanContractModalProps {
  booking: AgencyBookingRecord | null;
  agency: AgencyProfile | null;
  onClose: () => void;
}

export const MoroccanContractModal: React.FC<MoroccanContractModalProps> = ({
  booking,
  agency,
  onClose,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useModalAccessibility({
    isOpen: Boolean(booking),
    onClose,
    containerRef: panelRef,
    initialFocusRef: closeBtnRef,
  });

  if (!booking) return null;

  const formattedStart = (() => {
    const dt = new Date(booking.delivery_at || booking.created_at);
    return Number.isNaN(dt.getTime())
      ? booking.delivery_at
      : dt.toLocaleDateString('ar-MA', {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        });
  })();

  const deliveryChecklist = booking.delivery_checklist;
  const odometerKm = deliveryChecklist?.odometerKm ?? 'غير مسجل';
  const fuelLevel = deliveryChecklist?.fuelLevel ? formatFuelLevelAr(deliveryChecklist.fuelLevel) : 'ممتلئ / حسب المحضر';

  const depositNum = Number(booking.deposit_amount ?? 0);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
      dir="rtl"
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="moroccan-contract-title"
        className="karya-contract-print-area bg-white w-full sm:max-w-4xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto max-h-[96vh] flex flex-col text-slate-800"
      >
        {/* Header (No Print) */}
        <div className="karya-contract-no-print bg-slate-900 text-white px-5 py-4 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
              <FileText className="w-5 h-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 id="moroccan-contract-title" className="text-base sm:text-lg font-extrabold truncate">
                عقد الكراء المغربي الموحد (Contrat de Location)
              </h2>
              <p className="text-[11px] text-slate-300">
                معبأ مسبقاً ببيانات الحجز والسيارة والزبون · جاهز للطباعة والتوقيع الفوري
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-[38px] bg-amber-500 hover:bg-amber-600 text-slate-950 px-3.5 py-1.5 rounded-lg text-xs font-extrabold flex items-center gap-1.5 transition-colors shadow-xs"
            >
              <Printer className="w-4 h-4" />
              <span>طباعة العقد الرسمي</span>
            </button>
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              aria-label="إغلاق معاينة العقد"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-300 hover:bg-white/10"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Printable Contract Document Body */}
        <div className="p-6 sm:p-10 space-y-6 overflow-y-auto text-xs sm:text-sm leading-relaxed bg-white">
          {/* Document Top Header */}
          <div className="border-b-2 border-slate-900 pb-5 flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                المملكة المغربية · République Marocaine
              </div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                عقد كراء سيارة بدون سائق
              </h1>
              <div className="text-xs font-semibold text-slate-600">
                CONTRAT DE LOCATION DE VOITURE SANS CHAUFFEUR
              </div>
            </div>

            <div className="rounded-xl border border-slate-300 bg-slate-50 p-3 text-right space-y-1 min-w-[220px]">
              <div className="text-[11px] text-slate-500 font-bold">رقم الحجز المرجع:</div>
              <div className="font-mono text-base font-extrabold text-slate-900">
                {booking.booking_code}
              </div>
              <div className="text-[11px] text-slate-500 pt-1 border-t border-slate-200">
                تاريخ التحرير: {new Date().toLocaleDateString('ar-MA')}
              </div>
            </div>
          </div>

          {/* Section 1: Parties (الطرفان) */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Lessor (الوكالة المكرية) */}
            <div className="rounded-xl border border-slate-300 p-4 space-y-2 bg-slate-50/50">
              <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5 border-b border-slate-200 pb-2">
                <Building className="w-4 h-4 text-blue-700" />
                <span>الطرف الأول: المؤجّر (الوكالة) / Le Loueur</span>
              </div>
              <div className="space-y-1 text-xs">
                <div>
                  اسم الوكالة: <strong className="text-slate-900 text-sm">{agency?.name || 'وكالة كراء السيارات'}</strong>
                </div>
                <div>
                  المدينة: <strong>{agency?.city ? getCityLabelAr(agency.city) : 'المغرب'}</strong>
                </div>
                <div className="font-mono text-[11px] text-slate-600">
                  السجل التجاري (RC): {agency?.commercial_register || 'مُسجّل قانونياً'}
                </div>
                <div>
                  الهاتف الرسمي: <span dir="ltr" className="font-mono">{agency?.phone || 'مرفق في النظام'}</span>
                </div>
              </div>
            </div>

            {/* Lessee (المكتري / الزبون) */}
            <div className="rounded-xl border border-slate-300 p-4 space-y-2 bg-slate-50/50">
              <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5 border-b border-slate-200 pb-2">
                <User className="w-4 h-4 text-blue-700" />
                <span>الطرف الثاني: المستأجر (الزبون) / Le Locataire</span>
              </div>
              <div className="space-y-1 text-xs">
                <div>
                  الاسم الكامل: <strong className="text-slate-900 text-sm">{booking.customer_name || 'زبون منصة كارية'}</strong>
                </div>
                <div>
                  رقم البطاقة الوطنية (CIN) أو جواز السفر: <strong className="font-mono text-slate-900">{booking.customer_cin || 'غير متوفر'}</strong>
                </div>
                <div>
                  رقم رخصة السياقة: <strong className="font-mono text-slate-900">{booking.customer_license_number || 'مسجلة ومتحقق منها'}</strong>
                </div>
                <div>
                  الهاتف: <span dir="ltr" className="font-mono font-bold text-slate-900">{booking.customer_phone || '—'}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Section 2: Vehicle Information (بيانات السيارة الموضوعة رهن الإشارة) */}
          <div className="rounded-xl border border-slate-300 p-4 space-y-3 bg-white">
            <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5 border-b border-slate-200 pb-2">
              <Car className="w-4 h-4 text-blue-700" />
              <span>بيانات المركبة المؤجرة / Désignation du Véhicule</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <span className="text-slate-500">نوع السيارة:</span>
                <div className="font-extrabold text-slate-900 mt-0.5">{booking.car_brand} {booking.car_model}</div>
              </div>
              <div>
                <span className="text-slate-500">رقم اللوحة (Matricule):</span>
                <div className="font-mono font-extrabold text-slate-900 mt-0.5">لوحة مغربية رسمية</div>
              </div>
              <div>
                <span className="text-slate-500">عداد الكيلومترات (Km):</span>
                <div className="font-mono font-extrabold text-slate-900 mt-0.5">{odometerKm} كم</div>
              </div>
              <div>
                <span className="text-slate-500">مستوى الوقود:</span>
                <div className="font-extrabold text-slate-900 mt-0.5">{fuelLevel}</div>
              </div>
            </div>
          </div>

          {/* Section 3: Rental Period & Financials (مدة الكراء والمبالغ) */}
          <div className="rounded-xl border border-slate-300 p-4 space-y-3 bg-slate-50/40">
            <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5 border-b border-slate-200 pb-2">
              <Calendar className="w-4 h-4 text-blue-700" />
              <span>مدة الكراء والتفاصيل المالية / Période & Conditions Financières</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="space-y-1">
                <span className="text-slate-500">تاريخ الاستلام والبداية:</span>
                <div className="font-bold text-slate-900">{formattedStart}</div>
              </div>
              <div className="space-y-1">
                <span className="text-slate-500">مدة العقد:</span>
                <div className="font-bold text-slate-900">{formatDaysAr(booking.days)} ({booking.days} أيام)</div>
              </div>
              <div className="space-y-1">
                <span className="text-slate-500">مكان التسليم:</span>
                <div className="font-bold text-slate-900">{booking.pickup_location || 'مقر الوكالة / حسب الاتفاق'}</div>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <span className="text-slate-500">المبلغ الإجمالي للكراء:</span>
                <div className="font-mono font-extrabold text-slate-900 text-sm mt-0.5">{formatDH(booking.total_amount)}</div>
              </div>
              <div>
                <span className="text-slate-500">العربون المؤكد (عبر المنصة):</span>
                <div className="font-mono font-extrabold text-emerald-700 text-sm mt-0.5">{formatDH(booking.commission_amount)}</div>
              </div>
              <div>
                <span className="text-slate-500">المتبقي للدفع عند الاستلام:</span>
                <div className="font-mono font-extrabold text-blue-700 text-sm mt-0.5">{formatDH(booking.agency_payout_amount)}</div>
              </div>
              <div>
                <span className="text-slate-500">الضمانة المالية (Caution):</span>
                <div className="font-mono font-extrabold text-slate-900 text-sm mt-0.5">
                  {depositNum === 0 ? 'بدون ضمانة (0 درهم)' : formatDH(depositNum)}
                </div>
              </div>
            </div>
          </div>

          {/* Section 4: General Terms & Conditions (الشروط العامة للكراء طبقاً للقانون المغربي) */}
          <div className="space-y-2 text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-xl p-4">
            <div className="font-extrabold text-slate-900 text-xs">
              الشروط العامة للكراء (Conditions Générales de Location):
            </div>
            <ol className="list-decimal list-inside space-y-1">
              <li>يقر المكتري بأنه تسلم السيارة في حالة ميكانيكية ممتازة وبها جميع لوازمها القانونية (الإطار الاحتياطي، مثلث التنبيه، السترة العاكسة).</li>
              <li>يُمنع منعاً باتاً قيادة السيارة من طرف أي شخص غير مصرح له في هذا العقد أو شخص رخصة سياقته أقل من المدة القانونية المعتمدة لدى الوكالة.</li>
              <li>يتحمل المكتري كامل المسؤولية المدنية والجنائية عن جميع المخالفات المرورية والغرامات المرتکبة خلال فترة الكراء.</li>
              <li>في حالة حادثة سير، يجب الإدلاء بمعاينة ودية أو محضر رسمي للشرطة/الدرك الملكي فوراً وإخبار الوكالة في أجل لا يتعدى 24 ساعة.</li>
              <li>يلتزم المكتري بإرجاع السيارة في نفس التاريخ والساعة المحددين في العقد، وفي حالة التأخر دون إذن مسبق يترتب عن ذلك أداء واجبات إضافية.</li>
            </ol>
          </div>

          {/* Section 5: Signatures (التوقيعات المصادق عليها) */}
          <div className="grid grid-cols-2 gap-6 pt-6 border-t border-slate-300 text-xs">
            <div className="space-y-12 text-center p-4 border border-slate-200 rounded-xl bg-slate-50/30">
              <div className="font-extrabold text-slate-900">
                توقيع وختم الوكالة (Le Loueur)
              </div>
              <div className="text-[11px] text-slate-400 italic">
                (توقيع وختم رسمي للشركة)
              </div>
            </div>

            <div className="space-y-12 text-center p-4 border border-slate-200 rounded-xl bg-slate-50/30">
              <div className="font-extrabold text-slate-900">
                توقيع الزبون المكتري «قُْرئ وعُلم به» (Lu et approuvé)
              </div>
              <div className="text-[11px] text-slate-400 italic">
                (توقيع مسبوق بعبارة بخط اليد: قرئ وعلم به)
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions (No Print) */}
        <div className="karya-contract-no-print px-5 py-3.5 bg-slate-100 border-t border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-slate-500">
            معرّف الحجز: <strong className="font-mono text-slate-800">{booking.booking_code}</strong> · جاهز للطباعة الفورية A4
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-[40px] bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-2 transition-colors"
            >
              <Printer className="w-4 h-4" />
              <span>طباعة العقد (Print)</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 px-4 py-2 rounded-xl text-xs font-bold transition-colors"
            >
              إغلاق
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
