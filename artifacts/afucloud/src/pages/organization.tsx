import OrganizationPage from '@/screens/organization';
import { ProtectedPage } from '@/components/route-shell';

export default function OrganizationRoute() {
  return <ProtectedPage><OrganizationPage /></ProtectedPage>;
}
