// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { BankTransferCheckout } from '../../components/BankTransferCheckout';
import type { PlatformBank } from '../../types/karya';

describe('Karya Bank Transfer Checkout & Receipt Submission (Batch 3)', () => {
  const mockBank: PlatformBank = {
    id: 'bank-123',
    code: 'CIH',
    short_name: 'CIH Bank',
    display_name_ar: 'سي إي إتش بانك',
    account_holder_name: 'Karya Platform SARL',
    rib: '230780000000000012345678',
    channel_type: 'bank',
    sort_order: 1,
    is_active: true,
  };

  const defaultProps = {
    dailyPrice: 350,
    days: 3,
    totalAmount: 1050,
    commissionAmount: 105,
    agencyPayoutAmount: 945,
    depositAmount: 1500,
    banks: [mockBank],
    selectedBank: mockBank,
    banksLoading: false,
    banksError: null,
    onSelectBank: vi.fn(),
    onRetryLoadBanks: vi.fn(),
    receiptFile: null,
    receiptPreviewUrl: null,
    fileError: null,
    onReceiptSelected: vi.fn(),
    onFileError: vi.fn(),
    transferReference: '',
    onTransferReferenceChange: vi.fn(),
    senderAccountName: '',
    onSenderAccountNameChange: vi.fn(),
    transferChannelType: 'bank',
    onTransferChannelTypeChange: vi.fn(),
    transferReferenceError: null,
    senderAccountNameError: null,
  };

  it('1. accepts valid transfer reference input', () => {
    const onRefChange = vi.fn();
    const { container } = render(<BankTransferCheckout {...defaultProps} onTransferReferenceChange={onRefChange} />);
    
    const input = container.querySelector('#transfer-reference-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'TRF-2026-98124' } });
    expect(onRefChange).toHaveBeenCalledWith('TRF-2026-98124');
  });

  it('2. accepts sender account name input', () => {
    const onSenderChange = vi.fn();
    const { container } = render(<BankTransferCheckout {...defaultProps} onSenderAccountNameChange={onSenderChange} />);
    
    const input = container.querySelector('#sender-account-name-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Mohammed Alami' } });
    expect(onSenderChange).toHaveBeenCalledWith('Mohammed Alami');
  });

  it('3. allows selecting allowed transfer channel type', () => {
    const onChannelChange = vi.fn();
    const { container } = render(<BankTransferCheckout {...defaultProps} onTransferChannelTypeChange={onChannelChange} />);
    
    const select = container.querySelector('#transfer-channel-type-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'payment_agency' } });
    expect(onChannelChange).toHaveBeenCalledWith('payment_agency');
  });

  it('4. displays error messages when required fields have errors', () => {
    render(
      <BankTransferCheckout
        {...defaultProps}
        transferReferenceError="يرجى إدخال مرجع التحويل البنكي."
        senderAccountNameError="يرجى إدخال اسم صاحب الحساب أو المرسل."
      />
    );

    expect(screen.getByText('يرجى إدخال مرجع التحويل البنكي.')).toBeDefined();
    expect(screen.getByText('يرجى إدخال اسم صاحب الحساب أو المرسل.')).toBeDefined();
  });

  it('5. handles successful receipt file selection independently from transfer data', () => {
    const onReceiptSelected = vi.fn();
    const { container } = render(<BankTransferCheckout {...defaultProps} onReceiptSelected={onReceiptSelected} />);

    const file = new File(['dummy receipt content'], 'receipt.pdf', { type: 'application/pdf' });
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    
    fireEvent.change(fileInput, { target: { files: [file] } });

    expect(onReceiptSelected).toHaveBeenCalled();
  });

  it('6. validates active banks loading state and error handling without fake fallback in production', () => {
    render(
      <BankTransferCheckout
        {...defaultProps}
        banks={[]}
        selectedBank={null}
        banksError="تعذر تحميل الحسابات البنكية المعتمدة للمنصة."
      />
    );

    expect(screen.getByText(/تعذر تحميل الحسابات البنكية المعتمدة للمنصة/i)).toBeDefined();
    expect(screen.getByRole('button', { name: /إعادة تحميل الحسابات البنكية/i })).toBeDefined();
  });

  it('7. ensures transfer data fields (reference, sender name, channel type) are separate from receipt file', () => {
    const file = new File(['img'], 'receipt.png', { type: 'image/png' });
    render(
      <BankTransferCheckout
        {...defaultProps}
        transferReference="REF-1001"
        senderAccountName="Hassan Benali"
        transferChannelType="bank"
        receiptFile={file}
      />
    );

    expect(screen.getByDisplayValue('REF-1001')).toBeDefined();
    expect(screen.getByDisplayValue('Hassan Benali')).toBeDefined();
    expect(screen.getByText(/receipt.png/i)).toBeDefined();
  });
});
