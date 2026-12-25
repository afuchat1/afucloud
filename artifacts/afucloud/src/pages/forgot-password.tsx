import ForgotPasswordPage from '@/screens/forgot-password';
import { GuestPage } from '@/components/route-shell';

export default function ForgotPasswordRoute() {
  return <GuestPage><ForgotPasswordPage /></GuestPage>;
}
