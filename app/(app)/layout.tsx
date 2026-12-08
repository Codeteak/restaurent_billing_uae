import { AppShell } from "@/components/pos/AppShell";
import { ShopSettingsProvider } from "@/components/pos/ShopSettingsContext";
import { getShopSettingsAction } from "@/app/actions/settings";

export default async function AuthenticatedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const initialSettings = await getShopSettingsAction();

  return (
    <ShopSettingsProvider initialSettings={initialSettings}>
      <AppShell>{children}</AppShell>
    </ShopSettingsProvider>
  );
}
