export type FuelType = 'diesel' | 'essence' | 'hybrid' | 'electric';
export type TransmissionType = 'manual' | 'automatic';
export type CarAvailability = 'available' | 'unavailable';

export type BookingStatus =
  | 'pending_payment'
  | 'payment_uploaded'
  | 'payment_verified'
  | 'confirmed'
  | 'ready_for_pickup'
  | 'car_delivered'
  | 'rental_in_progress'
  | 'returned'
  | 'completed'
  | 'refund_requested'
  | 'refunded'
  | 'cancelled'
  | 'rejected'
  | 'disputed';

export type ActorRole = 'customer' | 'agency' | 'admin' | 'system';

export type RestrictionLevel = 'none' | 'restricted' | 'suspended';

export interface PlatformSettings {
  id: number;
  deposit_options: number[];
  max_deposit_amount: number;
  allow_zero_deposit: boolean;
  allow_check_guarantee: boolean;
  cheque_policy_note: string;
  min_license_years: number;
  quick_price_filters: number[];
  price_alert_threshold_pct: number;
  price_alert_min_sample: number;
  default_commission_rate: number;
  ranking_weights: {
    trust_weight: number;
    rating_weight: number;
    price_weight: number;
    availability_weight: number;
    trusted_badge_bonus: number;
  };
  updated_at?: string;
}

export interface HandoverChecklistSnapshot {
  checkedIds: string[];
  odometerKm: string;
  fuelLevel: '1/4' | '1/2' | '3/4' | '4/4' | '';
  notes: string;
  recordedBy: 'customer' | 'agency';
  recordedAt: string;
}

export interface CityOption {
  slug: string;
  nameAr: string;
  nameFr: string;
  latitude: number;
  longitude: number;
}

export interface PlatformBank {
  id: string;
  code: string;
  short_name: string;
  display_name_ar: string;
  account_holder_name: string;
  rib: string;
  logo_url?: string | null;
  channel_type?: string;
  sort_order: number;
  is_active: boolean;
  created_at?: string;
}

export interface CatalogCar {
  id: string;
  brand: string;
  model: string;
  category: string;
  seats: number;
  default_fuel: FuelType;
  default_transmission: TransmissionType;
  image_url: string;
  created_at?: string;
}

export interface CarOffer {
  id: string;
  agency_id: string;
  catalog_id?: string | null;
  agency_name: string;
  agency_logo_url?: string | null;
  agency_phone?: string;
  agency_verified?: boolean;
  agency_trusted_badge?: boolean;
  agency_trust_score?: number;
  agency_boost_priority?: number;
  agency_restriction_level?: RestrictionLevel;
  agency_additional_terms?: string | null;
  agency_rating: number;
  agency_rating_count: number;
  brand: string;
  model: string;
  model_year: number | null;
  color?: string | null;
  fuel_type: FuelType;
  transmission: TransmissionType;
  seats: number;
  primary_image_url: string;
  gallery_images: string[];
  daily_price: number;
  deposit_amount: number;
  city: string;
  status: CarAvailability;
  distance_km: number | null;
  is_booked?: boolean;
  booked_until?: string | null;
}

export interface CreatedBooking {
  booking_id: string;
  booking_code: string;
  car_label: string;
  car_image: string;
  agency_id?: string;
  agency_car_id?: string;
  agency_name: string;
  city: string;
  pickup_location?: string;
  customer_license_number?: string;
  customer_license_issue_date?: string;
  days: number;
  daily_price: number;
  deposit_amount: number;
  min_license_years_required?: number;
  rental_terms_snapshot?: string | null;
  total_amount: number;
  commission_amount: number;
  agency_payout_amount: number;
  delivery_at: string;
  status: BookingStatus;
  selected_bank_code?: string;
  receipt_url?: string;
  customer_phone?: string;
  agency_ack_status?: AgencyAckStatus;
  dispute_flag?: string | null;
  rejected_reason?: string | null;
  refund_allowed_by_admin?: boolean;
  delivery_checklist?: HandoverChecklistSnapshot | null;
  return_checklist?: HandoverChecklistSnapshot | null;
  has_review?: boolean;
  customer_access_token?: string;
}

export interface BookingVoucherData {
  booking_id: string;
  booking_code: string;
  status: BookingStatus;
  agency_id: string;
  agency_name: string;
  agency_logo_url: string | null;
  agency_verified: boolean;
  agency_trusted_badge: boolean;
  agency_city: string;
  car_label: string;
  car_model_year: number | null;
  car_fuel_type?: FuelType | null;
  car_transmission?: TransmissionType | null;
  days: number;
  daily_price: number;
  total_amount: number;
  commission_amount: number;
  agency_payout_amount: number;
  deposit_amount: number;
  min_license_years_required: number;
  delivery_at: string;
  return_at?: string | null;
  pickup_location?: string | null;
  rental_terms_snapshot?: string | null;
  payment_verified_at: string;
  voucher_verified_count: number;
  voucher_last_verified_at?: string | null;
  qr_token: string;
  delivery_checklist?: HandoverChecklistSnapshot | null;
  return_checklist?: HandoverChecklistSnapshot | null;
}

export interface AgencyVoucherVerificationResult {
  eligible: boolean;
  booking_id: string;
  booking_code: string;
  status: BookingStatus;
  car_label: string;
  car_model_year: number | null;
  days: number;
  daily_price: number;
  total_amount: number;
  commission_amount: number;
  agency_payout_amount: number;
  deposit_amount: number;
  min_license_years_required: number;
  delivery_at: string;
  return_at?: string | null;
  pickup_location?: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  pii_masked: boolean;
  agency_id: string;
  agency_name: string;
  agency_logo_url: string | null;
  voucher_verified_count: number;
  voucher_last_verified_at: string;
  delivery_checklist?: HandoverChecklistSnapshot | null;
  return_checklist?: HandoverChecklistSnapshot | null;
}

export interface AgencyProfile {
  id: string;
  owner_id?: string | null;
  name: string;
  phone: string;
  whatsapp_phone?: string | null;
  city: string;
  address?: string | null;
  logo_url?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  bank_name?: string | null;
  bank_account_holder?: string | null;
  bank_rib?: string | null;
  commercial_register?: string | null;
  verification_status: 'pending' | 'verified' | 'suspended';
  rating_avg: number;
  rating_count: number;
  terms_accepted_at?: string | null;
  strike_count?: number;
  warning_count?: number;
  restriction_level?: RestrictionLevel;
  trust_score?: number;
  is_trusted_badge?: boolean;
  boost_priority?: number;
  commission_override?: number | null;
  completed_bookings_count?: number;
  cancelled_by_agency_count?: number;
  additional_terms?: string | null;
  created_at?: string;
}

export type AgencyAckStatus = 'pending' | 'available' | 'unavailable';

export interface AgencyBookingRecord {
  id: string;
  booking_code: string;
  agency_car_id?: string | null;
  customer_name: string;
  customer_cin: string;
  customer_phone: string;
  customer_license_number?: string | null;
  customer_license_issue_date?: string | null;
  pickup_location?: string | null;
  days: number;
  daily_price: number;
  deposit_amount?: number;
  min_license_years_required?: number;
  commission_rate?: number;
  total_amount: number;
  commission_amount: number;
  agency_payout_amount: number;
  delivery_at: string;
  status: BookingStatus;
  platform_bank_id?: string | null;
  selected_bank_code?: string | null;
  receipt_url?: string | null;
  transfer_reference?: string | null;
  sender_account_name?: string | null;
  transfer_channel_type?: string | null;
  payment_rejection_reason?: string | null;
  settled_at?: string | null;
  retained_commission_amount?: number | null;
  refunded_amount?: number | null;
  refund_reason?: string | null;
  created_at: string;
  agency_id?: string | null;
  agency_name?: string;
  agency_phone?: string | null;
  car_brand?: string;
  car_model?: string;
  car_image?: string;
  car_city?: string;
  agency_ack_status?: AgencyAckStatus;
  agency_ack_at?: string | null;
  agency_ack_note?: string | null;
  reassigned_at?: string | null;
  dispute_flag?: string | null;
  rejected_reason?: string | null;
  refund_allowed_by_admin?: boolean;
  delivery_checklist?: HandoverChecklistSnapshot | null;
  return_checklist?: HandoverChecklistSnapshot | null;
}

export type ComplaintType =
  | 'off_platform_solicitation'
  | 'deposit_mismatch'
  | 'car_condition'
  | 'hidden_fees'
  | 'other';

export type EnforcementAction = 'none' | 'warning' | 'restriction' | 'suspension' | 'dismissed';

export interface BookingComplaint {
  id: string;
  booking_id: string;
  booking_code: string;
  agency_id: string | null;
  agency_name?: string;
  reporter_role: 'customer' | 'agency';
  complaint_type: ComplaintType;
  description: string;
  evidence_note?: string | null;
  status: 'open' | 'under_review' | 'resolved' | 'dismissed';
  enforcement_action?: EnforcementAction;
  admin_note?: string | null;
  created_at: string;
  resolved_at?: string | null;
}

export interface AuditLogEntry {
  id: string;
  actor_role: ActorRole;
  actor_id?: string | null;
  action: string;
  entity_type: string;
  entity_id?: string | null;
  details?: Record<string, unknown> | null;
  created_at: string;
}

export interface AdminReassignCarOption {
  car_id: string;
  agency_id: string;
  agency_name: string;
  agency_phone: string;
  brand: string;
  model: string;
  city: string;
  daily_price: number;
  deposit_amount?: number;
}

export interface PayoutRecord {
  id: string;
  booking_id: string;
  transfer_type: 'agency_payout' | 'customer_refund';
  agency_id: string | null;
  amount: number;
  recipient_name: string;
  recipient_bank: string;
  recipient_rib: string;
  bank_transfer_reference: string | null;
  status: 'pending' | 'processing' | 'sent' | 'failed';
  notes: string | null;
  sent_at: string | null;
  created_at: string;
}
