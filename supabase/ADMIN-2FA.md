# Amberflo — panel z weryfikacją dwuetapową

Instrukcja dla właściciela. Repozytorium i pliki GitHub Pages mogą być publiczne. Nie wpisuj tu haseł, kluczy, kodów, identyfikatorów telefonu ani zrzutów ekranu z konfiguracji.

## Przygotowanie

1. Zabezpiecz osobno konto właściciela Supabase, GitHub i pocztę. Zachowaj ich metody odzyskiwania poza telefonem. Jeśli Supabase loguje się przez GitHub, sprawdź też odzyskiwanie GitHub.
2. W projekcie Amberflo w Supabase otwórz Authentication → Users i sprawdź UUID konta administratora. W Table Editor → admin_users powinien być wyłącznie UUID uprawnionej osoby. Panel korzysta z tej listy. Gdy wpuszczasz nową osobę, użyj oddzielnego konta.
3. Authentication → Multi-Factor Authentication → App Authenticator (TOTP). Włącz rejestrację oraz weryfikację. W Authentication → Rate Limits sprawdź limit logowań hasłem i odświeżeń tokenów. Dla projektu z jednym administratorem proponuję 20 na 5 minut na IP, jeśli panel pozwala wybrać ten limit. Obejmuje wszystkie aplikacje projektu. Weryfikacja kodów ma osobny limit Supabase. Nie wyłączaj rejestracji TOTP przed połączeniem telefonu.
4. Utwórz w Resend klucz z uprawnieniami Sending access dla amberflo.pl. W Supabase → Vault dodaj sekret o nazwie `amberflo_resend`. Jako wartość wklej klucz wyłącznie do Vault. Sekrety Edge Functions są oddzielne. Nadawca alertów to zamowienia@amberflo.pl, odbiorca biuroamberflo@gmail.com. Jeśli chcesz innych adresów, popraw je w admin-security.sql przed wykonaniem.
5. Przygotuj aplikację Google lub Microsoft Authenticator. Zakończ edycję produktów. Poniższe czynności na chwilę zablokują zaplecze. Publiczne zakupy korzystają z odrębnych funkcji.

## Instalacja w istniejącym sklepie

W terminalu PowerShell w katalogu sklepu wykonaj poniższe polecenia. Jeśli CLI wymaga zalogowania, użyj `npx.cmd supabase login`. Sprawdź projekt przed potwierdzeniem. W wersjach CLI, które zamiast `--project-ref` przyjmują `--remote`, użyj `--remote=mptzogdtgwymlmuqmtmo`.

```powershell
npx.cmd supabase functions deploy ship-order --project-ref mptzogdtgwymlmuqmtmo --use-api
npx.cmd supabase functions deploy cancel-order --project-ref mptzogdtgwymlmuqmtmo --use-api
```

W Supabase → SQL Editor → New query wklej całą zawartość pliku `supabase/admin-security.sql` i wybierz Run. Skrypt wymaga wcześniejszych tabel sklepu i dostawy, Supabase Vault oraz pg_net. Uruchom jako postgres. Przy błędzie zatrzymaj publikację i sprawdź komunikat. Nie uruchamiaj ponownie pełnego schema.sql. W nowej instalacji kolejność to schema.sql, shipping-orders-upgrade.sql, admin-security.sql.

```powershell
git add admin.html admin.js admin-security.js admin-security.css supabase/schema.sql supabase/admin-security.sql supabase/ADMIN-2FA.md supabase/functions/_shared/admin.ts supabase/functions/ship-order/index.ts supabase/functions/cancel-order/index.ts
git diff --cached --stat
git commit -m "Zabezpieczenie panelu Amberflo przez 2FA i historia cen"
git pull --rebase origin main
git push origin main
```

Po błędzie przerwij przed następną komendą. Nie wymuszaj wysyłki. Poczekaj na zielony wynik publikacji w GitHub Actions.

## Pierwsze połączenie telefonu

1. Wejdź na https://amberflo.pl/admin.html i odśwież przez Ctrl+F5. Zaloguj się hasłem w ciągu 15 minut od rozpoczęcia konfiguracji. Nie udostępniaj ekranu podczas rejestracji.
2. Zeskanuj QR. Zapisz klucz ręczny w bezpiecznym miejscu poza telefonem przed wpisaniem pierwszego kodu. To pełny sekret TOTP, który pozwala odtworzyć wszystkie przyszłe kody. Nie jest jednorazowym kodem ratunkowym.
3. Wpisz sześć cyfr z aplikacji. Jeśli przy pierwszym logowaniu zamiast kodu QR panel prosi o kod nieznanego urządzenia, przerwij i sprawdź konto w Supabase.
4. W osobnej karcie SQL Editor uruchom polecenie pokazane w panelu po potwierdzeniu kodu. Sprawdź, czy dotyczy Twojego UUID i wyłącznie wpisu w amberflo_private.phones. Zapytanie powinno zwrócić jeden factor_id. Jeden administrator ma jedno zatwierdzone powiązanie. Ponowne polecenie nie zastąpi zatwierdzonego urządzenia.
5. Wróć do panelu i kliknij „Sprawdź dostęp”. Jeśli minęło 15 minut, rozpocznij logowanie ponownie. W kolejnych sesjach podajesz hasło i kod. Odświeżenie strony wymaga ponownego logowania. Panel nie przechowuje tokena odświeżania. Po upływie ważności tokena Supabase trzeba zalogować się ponownie nawet przy aktywnej pracy.
6. W zakładce Historia sprawdź logowanie i odbiór wiadomości. Wyloguj się i sprawdź ponowne wejście. Przetestuj zmianę ceny na ukrytym produkcie testowym i przywróć cenę. Nie anuluj prawdziwego zamówienia do testu.

Historia obejmuje udane wejścia do panelu i zmiany wartości istniejących cen, od instalacji. Wysyłka jest asynchroniczna. Przy błędzie poczty wpis zostaje w historii, bez automatycznych ponowień. „Przyjęto w Resend” oznacza przyjęcie przez API. Dostarczenie sprawdzisz w Resend. Tymczasowe wyniki pg_net wygasają. „Brak zlecenia” wymaga sprawdzenia Vault i pg_net.

## Utrata telefonu

Jeśli telefon został bezpiecznie wyczyszczony, możesz przywrócić tę samą konfigurację z klucza ręcznego. Jeśli ktoś mógł przejąć telefon lub klucz, odłącz powiązanie. W SQL Editor zastąp tekst TWOJ_UUID własnym UUID z Authentication → Users. Nie uruchamiaj tego przy zwykłym logowaniu.

```sql
begin;
update amberflo_private.sessions set closed = true where user_id = 'TWOJ_UUID'::uuid;
delete from amberflo_private.phones where user_id = 'TWOJ_UUID'::uuid returning factor_id;
commit;
```

Sprawdź ostatnie działania. Zmień hasło. Usuń zgubiony czynnik TOTP w administracji użytkownikiem Supabase lub przez zaufany serwer z [Admin API](https://supabase.com/docs/reference/javascript/auth-admin-deletefactor). Zaloguj się ponownie i zatwierdź nowy QR. Gdy nie masz dostępu do starego konta, możesz utworzyć osobnego użytkownika w Authentication → Users, usunąć uprawnienie starego UUID w public.admin_users i dodać nowy UUID. Dopiero wtedy powtórz konfigurację nowego telefonu. Nie usuwaj konta właściciela projektu i nie wyłączaj RLS.

## Dokumentacja

- [Supabase TOTP](https://supabase.com/docs/guides/auth/auth-mfa/totp)
- [Limity logowania](https://supabase.com/docs/guides/auth/rate-limits)
- [Vault](https://supabase.com/docs/guides/database/vault)
- [pg_net](https://supabase.com/docs/guides/database/extensions/pg_net)
- [Wdrażanie funkcji](https://supabase.com/docs/guides/functions/deploy)
