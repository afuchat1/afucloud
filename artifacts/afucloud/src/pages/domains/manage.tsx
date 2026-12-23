import type { GetServerSideProps } from 'next';
import DomainManagementPage from '@/screens/domain-management';
import { ProtectedPage } from '@/components/route-shell';

// Rendered per request: the screen reads the router (Cloudflare OAuth result)
// and the signed-in session, which are not available during static prerender.
export const getServerSideProps: GetServerSideProps = async () => ({ props: {} });

export default function DomainManagementRoute() {
  return <ProtectedPage><DomainManagementPage /></ProtectedPage>;
}
