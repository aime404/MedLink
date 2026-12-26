import React from 'react';
import { CLINICAL_CLEARANCE_STATES, deriveClinicalClearance } from '../../utils/clinicalClearance';

export { CLINICAL_CLEARANCE_STATES, deriveClinicalClearance };

export default function ClinicalClearanceBadge({ status, gate = null }) {
  const info = deriveClinicalClearance(gate || status);
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${info.badgeClass}`}>
      {info.label}
    </span>
  );
}
