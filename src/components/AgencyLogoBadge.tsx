import React, { useEffect, useState } from 'react';
import { Building2 } from 'lucide-react';
import { SUPABASE_URL } from '../lib/supabase';
import { resolveAgencyLogoDisplayUrl } from '../lib/agencyLogo';

interface AgencyLogoBadgeProps {
  logoUrl?: string | null;
  agencyName: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  isActive?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<AgencyLogoBadgeProps['size']>, string> = {
  xs: 'w-5 h-5 rounded-md',
  sm: 'w-8 h-8 rounded-lg',
  md: 'w-10 h-10 rounded-xl',
  lg: 'w-16 h-16 rounded-2xl',
};

const ICON_SIZE_CLASSES: Record<NonNullable<AgencyLogoBadgeProps['size']>, string> = {
  xs: 'w-3 h-3',
  sm: 'w-4 h-4',
  md: 'w-[18px] h-[18px]',
  lg: 'w-7 h-7',
};

export const AgencyLogoBadge: React.FC<AgencyLogoBadgeProps> = ({
  logoUrl,
  agencyName,
  size = 'md',
  isActive = false,
  className = '',
}) => {
  const resolvedUrl = resolveAgencyLogoDisplayUrl(logoUrl, SUPABASE_URL);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [resolvedUrl]);

  const sizeClass = SIZE_CLASSES[size];
  const iconSizeClass = ICON_SIZE_CLASSES[size];

  if (resolvedUrl && !imgFailed) {
    return (
      <div
        className={`${sizeClass} bg-white border border-[var(--karya-border)] overflow-hidden flex items-center justify-center shrink-0 shadow-2xs ${className}`}
      >
        <img
          src={resolvedUrl}
          alt={`شعار ${agencyName}`}
          loading="lazy"
          decoding="async"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-contain p-0.5"
        />
      </div>
    );
  }

  return (
    <div
      className={`${sizeClass} flex items-center justify-center shrink-0 transition-colors ${
        isActive
          ? 'bg-[var(--karya-primary)] text-white shadow-xs'
          : 'bg-[var(--karya-bg)] text-[var(--karya-primary)] border border-[var(--karya-border)]/80'
      } ${className}`}
      aria-hidden="true"
    >
      <Building2 className={iconSizeClass} />
    </div>
  );
};
