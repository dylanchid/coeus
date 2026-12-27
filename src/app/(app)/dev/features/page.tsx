import { notFound } from 'next/navigation';
import { verificationEnabled } from '@/lib/verification/verificationApi';
import { dashboardData } from '@/lib/verification/dashboard.server';
import { SqliteVerificationStore } from '@/lib/verification/verificationStore.server';
import { FeatureDashboard } from './FeatureDashboard';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const metadata = { title: 'Product verification', robots: { index: false, follow: false } };
export default function FeaturesPage() {
  if (!verificationEnabled({ nodeEnv: process.env.NODE_ENV, vercelEnv: process.env.VERCEL_ENV })) notFound();
  const store = new SqliteVerificationStore();
  try { return <FeatureDashboard initialData={dashboardData(store)} />; }
  finally { store.close(); }
}
