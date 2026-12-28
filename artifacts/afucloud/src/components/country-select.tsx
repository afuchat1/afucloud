import { cn } from '@/lib/utils';
import { COUNTRY_OPTIONS } from '@/lib/phone';

type CountrySelectProps = {
  id?: string;
  value: string;
  onChange: (countryCode: string) => void;
  disabled?: boolean;
  required?: boolean;
  className?: string;
};

/**
 * Picks the registrant's country. Its calling code is what the phone number in
 * front of it is written with, so the person never types "UG" or "+256".
 */
export function CountrySelect({ id, value, onChange, disabled, required, className }: CountrySelectProps) {
  return (
    <select
      id={id}
      value={value}
      onChange={event => onChange(event.target.value)}
      disabled={disabled}
      required={required}
      data-testid="select-cart-country"
      className={cn(
        'flex h-9 w-full rounded-md border border-input bg-transparent px-2 py-1 text-base shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
        className,
      )}
    >
      <option value="">Select a country</option>
      {COUNTRY_OPTIONS.map(country => (
        <option key={country.code} value={country.code}>
          {country.name} (+{country.callingCode})
        </option>
      ))}
    </select>
  );
}
