import DomainManagementPage from '@/screens/domain-management';
import { ProtectedPage } from '@/components/route-shell';

export default function DomainManagementRoute() {
  return <ProtectedPage><DomainManagementPage /></ProtectedPage>;
}
