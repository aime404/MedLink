import React from 'react';

export const PAYMENT_GATE_LABELS = {
  awaiting_payment: 'Awaiting payment',
  pending_authorization: 'Pending authorization',
  partially_paid: 'Partially paid',
  payment_confirmed: 'Payment confirmed',
  insurance_authorization_pending: 'Insurance authorization pending',
  insurance_authorized: 'Insurance authorized',
  released_for_service: 'Released for service',
  emergency_exception: 'Emergency exception',
  blocked: 'Blocked',
};

const PAYMENT_GATE_STYLES = {
  awaiting_payment: 'bg-amber-100 text-amber-800 border-amber-200',
  pending_authorization: 'bg-orange-100 text-orange-900 border-orange-300',
  partially_paid: 'bg-orange-100 text-orange-800 border-orange-200',
  payment_confirmed: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  insurance_authorization_pending: 'bg-sky-100 text-sky-800 border-sky-200',
  insurance_authorized: 'bg-teal-100 text-teal-800 border-teal-200',
  released_for_service: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  emergency_exception: 'bg-rose-100 text-rose-800 border-rose-200',
  blocked: 'bg-red-100 text-red-800 border-red-200',
};

export default function PaymentGateBadge({ status }) {
  const key = status || 'awaiting_payment';
  const label = PAYMENT_GATE_LABELS[key] || key;
  const cls = PAYMENT_GATE_STYLES[key] || 'bg-slate-100 text-slate-700 border-slate-200';
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${cls}`}>
      {label}
    </span>
  );
}
