import type { GetServerSideProps } from 'next';
import HostingPage from '@/screens/hosting';
import { ProtectedPage } from '@/components/route-shell';

// Rendered per request: the screen reads the router and the signed-in session,
// which are not available during static prerender.
export const getServerSideProps: GetServerSideProps = async () => ({ props: {} });

export default function HostingRoute() {
  return <ProtectedPage><HostingPage /></ProtectedPage>;
}
