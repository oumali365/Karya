import React, { useState } from 'react';
import { 
  Car, Shield, MapPin, Phone, Calendar, CheckCircle2, AlertCircle, 
  Upload, Search, FileText, UserCheck, Building2, CreditCard, Clock, Star, ArrowRight, Menu, X
} from 'lucide-react';

interface CarOffer {
  id: string;
  brand: string;
  model: string;
  year: number;
  city: string;
  dailyPrice: number;
  category: string;
  transmission: string;
  fuel: string;
  agencyName: string;
  verified: boolean;
  image: string;
}

const SAMPLE_CARS: CarOffer[] = [
  {
    id: 'car-1',
    brand: 'Dacia',
    model: 'Logan',
    year: 2024,
    city: 'الدار البيضاء (Casablanca)',
    dailyPrice: 250,
    category: 'اقتصادية',
    transmission: 'مانيوال',
    fuel: 'ديزل',
    agencyName: 'كاريـا إكسبريس لتأجير السيارات',
    verified: true,
    image: 'https://images.unsplash.com/photo-1541899481282-d53bffe3c351?auto=format&fit=crop&q=80&w=800'
  },
  {
    id: 'car-2',
    brand: 'Renault',
    model: 'Clio 5',
    year: 2024,
    city: 'مراكش (Marrakech)',
    dailyPrice: 350,
    category: 'متوسطة',
    transmission: 'أوتوماتيك',
    fuel: 'ديزل',
    agencyName: 'أطلس كار للسيارات الفاخرة',
    verified: true,
    image: 'https://images.unsplash.com/photo-1552519507-da3b142c6e3d?auto=format&fit=crop&q=80&w=800'
  },
  {
    id: 'car-3',
    brand: 'Hyundai',
    model: 'Tucson',
    year: 2025,
    city: 'طنجة (Tangier)',
    dailyPrice: 600,
    category: 'دفع رباعي',
    transmission: 'أوتوماتيك',
    fuel: 'ديزل',
    agencyName: 'البوغاز لتأجير السيارات',
    verified: true,
    image: 'https://images.unsplash.com/photo-1533473359331-0135ef1b58bf?auto=format&fit=crop&q=80&w=800'
  },
  {
    id: 'car-4',
    brand: 'Peugeot',
    model: '208',
    year: 2023,
    city: 'الرباط (Rabat)',
    dailyPrice: 300,
    category: 'اقتصادية',
    transmission: 'مانيوال',
    fuel: 'ديزل',
    agencyName: 'الرباط برستيج كار',
    verified: true,
    image: 'https://images.unsplash.com/photo-1503376780353-7e6692767b70?auto=format&fit=crop&q=80&w=800'
  }
];

export default function App() {
  const [selectedCity, setSelectedCity] = useState('الكل');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCar, setSelectedCar] = useState<CarOffer | null>(null);
  const [bookingStep, setBookingStep] = useState<'details' | 'payment' | 'success'>('details');
  const [activeTab, setActiveTab] = useState<'catalog' | 'portal' | 'verify'>('catalog');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Booking form state
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [rentalDays, setRentalDays] = useState(3);
  const [bookingCode, setBookingCode] = useState('');
  const [receiptUploaded, setReceiptUploaded] = useState(false);

  const filteredCars = SAMPLE_CARS.filter(car => {
    const matchesCity = selectedCity === 'الكل' || car.city.includes(selectedCity);
    const matchesQuery = car.brand.toLowerCase().includes(searchQuery.toLowerCase()) || 
                         car.model.toLowerCase().includes(searchQuery.toLowerCase()) ||
                         car.agencyName.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesCity && matchesQuery;
  });

  const handleStartBooking = (car: CarOffer) => {
    setSelectedCar(car);
    setBookingStep('details');
    setReceiptUploaded(false);
  };

  const handleConfirmBooking = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerName || !customerPhone) {
      alert('الرجاء إدخال الاسم ورقم الهاتف.');
      return;
    }
    setBookingCode('KARYA-' + Math.floor(100000 + Math.random() * 900000));
    setBookingStep('payment');
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans">
      {/* Header */}
      <header className="sticky top-0 z-50 bg-white/90 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-20 flex items-center justify-between">
          <div className="flex items-center space-x-3 space-x-reverse cursor-pointer" onClick={() => setActiveTab('catalog')}>
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-emerald-600 to-teal-500 flex items-center justify-center text-white shadow-lg shadow-emerald-600/20">
              <Car className="w-6 h-6" />
            </div>
            <div>
              <span className="text-2xl font-black bg-gradient-to-r from-emerald-700 to-teal-700 bg-clip-text text-transparent">كاريـا</span>
              <span className="block text-xs font-medium text-slate-500">منصة تأجير السيارات الموثوقة بالمغرب</span>
            </div>
          </div>

          <nav className="hidden md:flex items-center space-x-8 space-x-reverse">
            <button 
              onClick={() => setActiveTab('catalog')} 
              className={`font-medium transition-colors ${activeTab === 'catalog' ? 'text-emerald-700 font-bold' : 'text-slate-600 hover:text-emerald-600'}`}
            >
              السيارات المتاحة
            </button>
            <button 
              onClick={() => setActiveTab('portal')} 
              className={`font-medium transition-colors ${activeTab === 'portal' ? 'text-emerald-700 font-bold' : 'text-slate-600 hover:text-emerald-600'}`}
            >
              بوابة الوكلاء والشراكات
            </button>
            <button 
              onClick={() => setActiveTab('verify')} 
              className={`font-medium transition-colors ${activeTab === 'verify' ? 'text-emerald-700 font-bold' : 'text-slate-600 hover:text-emerald-600'}`}
            >
              التحقق من قسيمة الحجز
            </button>
          </nav>

          <div className="hidden md:flex items-center space-x-4 space-x-reverse">
            <div className="flex items-center space-x-2 space-x-reverse text-xs bg-emerald-50 text-emerald-800 px-3 py-1.5 rounded-full border border-emerald-200">
              <Shield className="w-4 h-4 text-emerald-600" />
              <span>دفع آمن معتمد</span>
            </div>
          </div>

          <button 
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="md:hidden p-2 text-slate-600 hover:text-emerald-600"
          >
            {mobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
          </button>
        </div>

        {mobileMenuOpen && (
          <div className="md:hidden bg-white border-b border-slate-200 px-4 pt-2 pb-4 space-y-3">
            <button 
              onClick={() => { setActiveTab('catalog'); setMobileMenuOpen(false); }}
              className="block w-full text-right py-2 font-medium text-slate-700 hover:text-emerald-600"
            >
              السيارات المتاحة
            </button>
            <button 
              onClick={() => { setActiveTab('portal'); setMobileMenuOpen(false); }}
              className="block w-full text-right py-2 font-medium text-slate-700 hover:text-emerald-600"
            >
              بوابة الوكلاء والشراكات
            </button>
            <button 
              onClick={() => { setActiveTab('verify'); setMobileMenuOpen(false); }}
              className="block w-full text-right py-2 font-medium text-slate-700 hover:text-emerald-600"
            >
              التحقق من قسيمة الحجز
            </button>
          </div>
        )}
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
        {activeTab === 'catalog' && (
          <div className="space-y-10">
            {/* Hero Section */}
            <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-slate-900 via-emerald-950 to-teal-900 text-white p-8 md:p-12 shadow-2xl">
              <div className="absolute inset-0 bg-[url('https://images.unsplash.com/photo-1492144534655-ae79c964c9d7?auto=format&fit=crop&q=80&w=1600')] opacity-15 bg-cover bg-center"></div>
              <div className="relative z-10 max-w-2xl space-y-6">
                <div className="inline-flex items-center space-x-2 space-x-reverse bg-emerald-500/20 border border-emerald-400/30 px-4 py-1.5 rounded-full text-emerald-300 text-sm font-semibold">
                  <Star className="w-4 h-4 text-yellow-400 fill-yellow-400" />
                  <span>المنصة الأولى المضمونة لتأجير السيارات في المغرب</span>
                </div>
                <h1 className="text-4xl md:text-5xl font-extrabold tracking-tight leading-tight">
                  اكتشف سيارتك المفضلة وانطلق بكل أمان وثقة.
                </h1>
                <p className="text-slate-300 text-lg">
                  أسعار شفافة، وكلاء معتمدون بمعايير صارمة، وحجز فوري موثق عبر نظام التحقق الآمن.
                </p>
                <div className="flex flex-wrap gap-4 pt-2">
                  <div className="flex items-center space-x-2 space-x-reverse bg-white/10 backdrop-blur px-4 py-2 rounded-xl text-sm">
                    <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                    <span>أسعار بدون رسوم مخفية</span>
                  </div>
                  <div className="flex items-center space-x-2 space-x-reverse bg-white/10 backdrop-blur px-4 py-2 rounded-xl text-sm">
                    <Shield className="w-5 h-5 text-emerald-400" />
                    <span>تأمين شامل وشفاف</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Filters & Search */}
            <div className="bg-white rounded-2xl p-6 shadow-sm border border-slate-200 space-y-4">
              <div className="flex flex-col md:flex-row gap-4 items-center justify-between">
                <div className="relative w-full md:w-96">
                  <Search className="absolute right-4 top-3.5 w-5 h-5 text-slate-400" />
                  <input 
                    type="text"
                    placeholder="ابحث بالماركة، الموديل أو الوكالة..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pr-12 pl-4 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm"
                  />
                </div>

                <div className="flex items-center space-x-2 space-x-reverse w-full md:w-auto overflow-x-auto pb-2 md:pb-0">
                  {['الكل', 'الدار البيضاء', 'مراكش', 'طنجة', 'الرباط'].map((city) => (
                    <button
                      key={city}
                      onClick={() => setSelectedCity(city)}
                      className={`px-4 py-2 rounded-xl text-sm font-medium whitespace-nowrap transition-all ${
                        selectedCity === city 
                          ? 'bg-emerald-700 text-white shadow-md shadow-emerald-700/20' 
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {city}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Car Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
              {filteredCars.map((car) => (
                <div key={car.id} className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm hover:shadow-xl transition-all duration-300 flex flex-col group">
                  <div className="relative h-48 overflow-hidden bg-slate-100">
                    <img 
                      src={car.image} 
                      alt={`${car.brand} ${car.model}`}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                    />
                    <div className="absolute top-3 right-3 bg-white/90 backdrop-blur px-3 py-1 rounded-full text-xs font-bold text-emerald-800 flex items-center space-x-1 space-x-reverse shadow">
                      <Shield className="w-3.5 h-3.5 text-emerald-600" />
                      <span>{car.agencyName}</span>
                    </div>
                  </div>

                  <div className="p-5 flex-1 flex flex-col justify-between space-y-4">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold px-2.5 py-1 bg-emerald-50 text-emerald-700 rounded-md">
                          {car.category}
                        </span>
                        <span className="text-xs text-slate-500">{car.year}</span>
                      </div>
                      <h3 className="text-lg font-bold text-slate-900">{car.brand} {car.model}</h3>
                      <div className="flex items-center space-x-1.5 space-x-reverse text-slate-500 text-xs">
                        <MapPin className="w-3.5 h-3.5 text-emerald-600" />
                        <span>{car.city}</span>
                      </div>
                    </div>

                    <div className="pt-4 border-t border-slate-100 flex items-center justify-between">
                      <div>
                        <span className="text-2xl font-black text-emerald-700">{car.dailyPrice}</span>
                        <span className="text-xs text-slate-500 mr-1">درهم / يوم</span>
                      </div>
                      <button 
                        onClick={() => handleStartBooking(car)}
                        className="bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2.5 rounded-xl text-sm font-semibold shadow-md shadow-emerald-700/20 transition-all flex items-center space-x-1 space-x-reverse"
                      >
                        <span>احجز الآن</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'portal' && (
          <div className="max-w-4xl mx-auto bg-white rounded-3xl p-8 border border-slate-200 shadow-sm space-y-8">
            <div className="text-center space-y-3">
              <div className="w-16 h-16 bg-emerald-50 text-emerald-700 rounded-2xl mx-auto flex items-center justify-center">
                <Building2 className="w-8 h-8" />
              </div>
              <h2 className="text-3xl font-bold text-slate-900">بوابة وكالات تأجير السيارات المعتمدة</h2>
              <p className="text-slate-600 max-w-lg mx-auto">
                انضم إلى شبكة كاريـا وضاعف حجوزاتك بأمان تام مع نظام تسوية مالي موثوق وعملاء موثقين.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-4">
              <div className="bg-slate-50 p-6 rounded-2xl border border-slate-200 text-center space-y-3">
                <div className="w-10 h-10 bg-emerald-100 text-emerald-700 rounded-xl mx-auto flex items-center justify-center font-bold">1</div>
                <h3 className="font-bold text-slate-900">سجل وكالتك</h3>
                <p className="text-xs text-slate-600">قدم وثائق الاعتماد الضريبية والتجارية للتحقق من الشفافية.</p>
              </div>
              <div className="bg-slate-50 p-6 rounded-2xl border border-slate-200 text-center space-y-3">
                <div className="w-10 h-10 bg-emerald-100 text-emerald-700 rounded-xl mx-auto flex items-center justify-center font-bold">2</div>
                <h3 className="font-bold text-slate-900">أضف أسطول سياراتك</h3>
                <p className="text-xs text-slate-600">اعرض سياراتك مع الأسعار وشروط التسليم والاستلام بمرونة.</p>
              </div>
              <div className="bg-slate-50 p-6 rounded-2xl border border-slate-200 text-center space-y-3">
                <div className="w-10 h-10 bg-emerald-100 text-emerald-700 rounded-xl mx-auto flex items-center justify-center font-bold">3</div>
                <h3 className="font-bold text-slate-900">استقبل الحجوزات</h3>
                <p className="text-xs text-slate-600">تلقى إشعارات الحجوزات المؤكدة والمدفوعة مع عربون مضمون.</p>
              </div>
            </div>

            <div className="p-6 bg-emerald-50 rounded-2xl border border-emerald-200 flex flex-col md:flex-row items-center justify-between gap-4">
              <div className="space-y-1 text-center md:text-right">
                <h4 className="font-bold text-emerald-900 text-lg">هل تمتلك وكالة تأجير سيارات؟</h4>
                <p className="text-xs text-emerald-700">ابدأ معنا اليوم وتمتع بدعم فني مستمر وتسوية مالية فورية.</p>
              </div>
              <button 
                onClick={() => alert('مرحباً بك! يرجى التواصل مع فريق الشراكات عبر البريد الإلكتروني partners@karya.ma')}
                className="bg-emerald-700 hover:bg-emerald-800 text-white px-6 py-3 rounded-xl font-semibold text-sm shadow-lg shadow-emerald-700/20 whitespace-nowrap"
              >
                انضم الآن كشريك معتمد
              </button>
            </div>
          </div>
        )}

        {activeTab === 'verify' && (
          <div className="max-w-xl mx-auto bg-white rounded-3xl p-8 border border-slate-200 shadow-sm space-y-6">
            <div className="text-center space-y-2">
              <div className="w-14 h-14 bg-emerald-50 text-emerald-700 rounded-2xl mx-auto flex items-center justify-center">
                <UserCheck className="w-7 h-7" />
              </div>
              <h2 className="text-2xl font-bold text-slate-900">التحقق من قسيمة الحجز الرسمية</h2>
              <p className="text-xs text-slate-500">أدخل رمز الحجز أو مسح القسيمة للتحقق من صلاحية الحجز والعربون.</p>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">رمز الحجز (مثال: KARYA-XXXXXX)</label>
                <input 
                  type="text" 
                  placeholder="KARYA-123456"
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-emerald-500"
                />
              </div>
              <button 
                onClick={() => alert('الحجز موثق وصحيح ومعتمد من طرف إدارة المنصة.')}
                className="w-full bg-emerald-700 hover:bg-emerald-800 text-white py-3 rounded-xl font-semibold text-sm shadow-md transition-all"
              >
                تحقق من القسيمة الآن
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Booking Modal */}
      {selectedCar && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 md:p-8 shadow-2xl space-y-6 relative max-h-[90vh] overflow-y-auto">
            <button 
              onClick={() => setSelectedCar(null)}
              className="absolute top-6 left-6 p-2 text-slate-400 hover:text-slate-600 rounded-full bg-slate-100"
            >
              <X className="w-5 h-5" />
            </button>

            {bookingStep === 'details' && (
              <form onSubmit={handleConfirmBooking} className="space-y-6">
                <div>
                  <h3 className="text-2xl font-bold text-slate-900">حجز {selectedCar.brand} {selectedCar.model}</h3>
                  <p className="text-xs text-slate-500 mt-1">{selectedCar.agencyName} - {selectedCar.city}</p>
                </div>

                <div className="p-4 bg-emerald-50 rounded-2xl border border-emerald-200 flex items-center justify-between">
                  <div>
                    <span className="text-xs text-slate-600 block">السعر اليومي</span>
                    <span className="text-xl font-black text-emerald-700">{selectedCar.dailyPrice} درهم</span>
                  </div>
                  <div className="text-left">
                    <span className="text-xs text-slate-600 block">عربون الحجز (20%)</span>
                    <span className="text-xl font-black text-teal-700">{(selectedCar.dailyPrice * rentalDays * 0.2).toFixed(0)} درهم</span>
                  </div>
                </div>

                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">الاسم الكامل</label>
                    <input 
                      type="text" 
                      required
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="محمد العلوي"
                      className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">رقم الهاتف المحمول</label>
                    <input 
                      type="tel" 
                      required
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="+212 600 000000"
                      className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">عدد أيام الإيجار</label>
                    <input 
                      type="number" 
                      min={1} 
                      max={30}
                      value={rentalDays}
                      onChange={(e) => setRentalDays(Number(e.target.value))}
                      className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                </div>

                <button 
                  type="submit"
                  className="w-full bg-emerald-700 hover:bg-emerald-800 text-white py-3.5 rounded-xl font-semibold shadow-lg shadow-emerald-700/20 transition-all"
                >
                  تابع إلى التحويل البنكي ودفع العربون
                </button>
              </form>
            )}

            {bookingStep === 'payment' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-2xl font-bold text-slate-900">تأكيد دفع عربون الحجز</h3>
                  <p className="text-xs text-slate-500 mt-1">رمز الحجز المؤقت: <span className="font-mono font-bold text-emerald-700">{bookingCode}</span></p>
                </div>

                <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
                  <div className="flex items-center space-x-2 space-x-reverse text-sm font-bold text-slate-800">
                    <CreditCard className="w-5 h-5 text-emerald-600" />
                    <span>الحساب البنكي الرسمي للمنصة (التحويل البنكي / Wafacash)</span>
                  </div>
                  <div className="text-xs text-slate-600 space-y-1">
                    <p>اسم البنك: التجاري وفا بنك</p>
                    <p>رقم الحساب (RIB): <span className="font-mono font-bold">007 810 000000000000000 12</span></p>
                    <p className="text-emerald-700 font-semibold pt-1">المبلغ الواجب تحويله: {(selectedCar.dailyPrice * rentalDays * 0.2).toFixed(0)} درهم</p>
                  </div>
                </div>

                <div className="space-y-3">
                  <label className="block text-xs font-semibold text-slate-700">تحميل وصل التحويل أو الإيصال</label>
                  <div 
                    onClick={() => setReceiptUploaded(true)}
                    className={`border-2 border-dashed rounded-2xl p-6 text-center cursor-pointer transition-all ${
                      receiptUploaded ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-slate-300 hover:border-emerald-500 bg-slate-50'
                    }`}
                  >
                    <Upload className="w-8 h-8 mx-auto mb-2 text-emerald-600" />
                    {receiptUploaded ? (
                      <p className="text-sm font-bold">تم إرفاق الوصل بنجاح! جاهز للمراجعة.</p>
                    ) : (
                      <p className="text-xs text-slate-600">انقر هنا لرفع صورة وصل الدفع أو إيصال التحويل</p>
                    )}
                  </div>
                </div>

                <button 
                  disabled={!receiptUploaded}
                  onClick={() => setBookingStep('success')}
                  className={`w-full py-3.5 rounded-xl font-semibold text-white transition-all ${
                    receiptUploaded ? 'bg-emerald-700 hover:bg-emerald-800 shadow-lg shadow-emerald-700/20' : 'bg-slate-300 cursor-not-allowed'
                  }`}
                >
                  تأكيد وإرسال الوصل للمراجعة الإدارية
                </button>
              </div>
            )}

            {bookingStep === 'success' && (
              <div className="text-center space-y-6 py-6">
                <div className="w-20 h-20 bg-emerald-100 text-emerald-600 rounded-full mx-auto flex items-center justify-center shadow-inner">
                  <CheckCircle2 className="w-10 h-10" />
                </div>
                <div className="space-y-2">
                  <h3 className="text-2xl font-bold text-slate-900">تم إرسال حجزك بنجاح!</h3>
                  <p className="text-sm text-slate-600">
                    رمز حجزك الرسمي هو: <span className="font-mono font-bold text-emerald-700 text-lg">{bookingCode}</span>
                  </p>
                  <p className="text-xs text-slate-500 max-w-xs mx-auto">
                    سيقوم فريق الإدارة بمراجعة وصل التحويل وتأكيد الحجز فوراً وإرسال قسيمة الحجز الموثقة عبر الواتساب.
                  </p>
                </div>
                <button 
                  onClick={() => { setSelectedCar(null); setBookingStep('details'); }}
                  className="bg-emerald-700 hover:bg-emerald-800 text-white px-8 py-3 rounded-xl font-semibold text-sm shadow-md"
                >
                  العودة للرئيسية
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Footer */}
      <footer className="bg-slate-900 text-slate-400 py-12 border-t border-slate-800 mt-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 text-center space-y-4">
          <div className="flex items-center justify-center space-x-2 space-x-reverse text-white font-bold text-xl">
            <Car className="w-6 h-6 text-emerald-500" />
            <span>كاريـا (Karya)</span>
          </div>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            منصة مغربية متكاملة لتأجير السيارات مع حماية متقدمة للمعاملات وعقود رقمية موثقة.
          </p>
          <p className="text-xs text-slate-600 pt-4 border-t border-slate-800">
            &copy; 2026 Karya.ma - جميع الحقوق محفوظة.
          </p>
        </div>
      </footer>
    </div>
  );
}
