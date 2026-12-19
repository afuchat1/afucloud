import type { GetServerSideProps } from 'next';
import AnalyticsPage from '@/screens/analytics';
import { ProtectedPage } from '@/components/route-shell';

// Rendered per request: the screen reads the router and the signed-in session,
// which are not available during static prerender.
export const getServerSideProps: GetServerSideProps = async () => ({ props: {} });

export default function AnalyticsRoute() {
  return <ProtectedPage><AnalyticsPage /></ProtectedPage>;
}
