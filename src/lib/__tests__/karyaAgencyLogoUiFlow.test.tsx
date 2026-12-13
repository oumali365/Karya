// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const {
  mockFrom,
  mockRpc,
  mockUploadToSignedUrl,
  mockChannel,
  mockRemoveChannel,
} = vi.hoisted(() => {
  const chainChannel = {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn().mockReturnThis(),
  };
  return {
    mockFrom: vi.fn(),
    mockRpc: vi.fn(),
    mockUploadToSignedUrl: vi.fn(),
    mockChannel: vi.fn(() => chainChannel),
    mockRemoveChannel: vi.fn(),
  };
});

vi.mock('../supabase', async () => {
  const actual = await vi.importActual<typeof import('../supabase')>('../supabase');
  return {
    ...actual,
    isSupabaseConfigured: true,
    SUPABASE_URL: 'https://demo-karya.supabase.co',
    supabase: {
      from: mockFrom,
      rpc: mockRpc,
      storage: {
        from: vi.fn(() => ({
          uploadToSignedUrl: mockUploadToSignedUrl,
        })),
      },
      channel: mockChannel,
      removeChannel: mockRemoveChannel,
    },
  };
});

vi.mock('../imageCompression', () => ({
  compressImageFile: vi.fn(async (file: File) => ({
    file,
    originalBytes: file.size,
    compressedBytes: file.size,
    wasCompressed: false,
  })),
}));

import { AgencyPortal } from '../../components/AgencyPortal';

const AGENCY_ID = '11111111-1111-4111-8111-111111111111';
const UPLOADED_PATH = `logos/${AGENCY_ID}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png`;
const UPLOADED_PUBLIC_URL = `https://demo-karya.supabase.co/storage/v1/object/public/agency-logos/${UPLOADED_PATH}`;

const BASE_AGENCY = {
  id: AGENCY_ID,
  name: 'وكالة النخيل',
  phone: '0661223344',
  city: 'Casablanca',
  latitude: null,
  longitude: null,
  logo_url: null as string | null,
  verification_status: 'verified',
  rating_avg: 4.8,
  rating_count: 5,
  terms_accepted_at: '2026-12-01T10:00:00Z',
  trust_score: 88,
  is_trusted_badge: true,
  restriction_level: 'none',
  warning_count: 0,
  additional_terms: null,
};

describe('AgencyPortal — Logo upload, validation, and removal UI flow', () => {
  const fetchMock = vi.fn();
  let currentLogoUrl: string | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    currentLogoUrl = null;
    vi.stubGlobal('fetch', fetchMock);

    mockRpc.mockResolvedValue({ data: null, error: null });
    mockFrom.mockImplementation(() => ({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
        }),
        order: vi.fn().mockResolvedValue({ data: [], error: null }),
      }),
    }));
    mockUploadToSignedUrl.mockResolvedValue({ data: { path: UPLOADED_PATH }, error: null });

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/agency/session') {
        return new Response(
          JSON.stringify({
            authenticated: true,
            agency: { ...BASE_AGENCY, logo_url: currentLogoUrl },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/agency/data') {
        return new Response(
          JSON.stringify({
            ok: true,
            agency: { ...BASE_AGENCY, logo_url: currentLogoUrl },
            cars: [],
            bookings: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/agency/action') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (body.action === 'request_logo_upload') {
          return new Response(
            JSON.stringify({
              ok: true,
              path: UPLOADED_PATH,
              token: 'signed-logo-token',
              publicUrl: UPLOADED_PUBLIC_URL,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (body.action === 'set_logo') {
          currentLogoUrl = body.payload?.logoPath ? UPLOADED_PUBLIC_URL : null;
          return new Response(
            JSON.stringify({
              ok: true,
              data: { ...BASE_AGENCY, logo_url: currentLogoUrl },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('uploads a PNG logo via signed upload URL, updates preview, rejects SVG, and supports removal', async () => {
    render(<AgencyPortal onGoToCustomer={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getAllByText('وكالة النخيل').length).toBeGreaterThan(0);
    });

    // Open agency menu drawer then navigate to Agency Profile Settings
    fireEvent.click(screen.getByRole('button', { name: 'فتح قائمة الوكالة' }));
    fireEvent.click(screen.getByRole('button', { name: /معلومات الوكالة/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'شعار الوكالة' })).toBeTruthy();
    });

    const fileInput = screen.getByLabelText('اختيار ملف شعار الوكالة') as HTMLInputElement;

    // 1. Reject unsupported SVG file client-side before hitting server
    const svgFile = new File(['<svg></svg>'], 'logo.svg', { type: 'image/svg+xml' });
    fireEvent.change(fileInput, { target: { files: [svgFile] } });

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('صيغة الشعار غير مدعومة');
    });
    expect(mockUploadToSignedUrl).not.toHaveBeenCalled();

    // 2. Upload valid PNG logo
    const pngFile = new File([new Uint8Array([137, 80, 78, 71])], 'agency-logo.png', {
      type: 'image/png',
    });
    fireEvent.change(fileInput, { target: { files: [pngFile] } });

    await waitFor(() => {
      expect(mockUploadToSignedUrl).toHaveBeenCalledWith(
        UPLOADED_PATH,
        'signed-logo-token',
        pngFile,
      );
    });

    await waitFor(() => {
      expect(screen.getAllByAltText('شعار وكالة النخيل').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText(/تم رفع شعار الوكالة/)).toBeTruthy();
    });

    // Open drawer again to verify sidebar header badge also displays the uploaded logo
    fireEvent.click(screen.getByRole('button', { name: 'فتح قائمة الوكالة' }));
    await waitFor(() => {
      expect(screen.getAllByAltText('شعار وكالة النخيل').length).toBeGreaterThanOrEqual(2);
    });

    // 3. Remove logo cleanly
    fireEvent.click(screen.getByRole('button', { name: /إزالة الشعار/i }));

    await waitFor(() => {
      expect(screen.queryAllByAltText('شعار وكالة النخيل')).toHaveLength(0);
      expect(screen.getByText(/تمت إزالة شعار الوكالة/)).toBeTruthy();
    });
  });
});
