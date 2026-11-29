import type { Metadata } from 'next';

import { PremiumLanding } from '../_components/premium-landing';

export const metadata: Metadata = {
  title: 'ViewMark | Premium 3D workflow validation',
  description:
    'A premium ViewMark validation page for a browser-based 3D review workflow with server-side processing, client sharing, and feedback in scene context.',
};

export default function PremiumValidationPage() {
  return <PremiumLanding />;
}
