// Gets a fresh rented Xfce desktop ready through its screen alone: Chrome with nothing that pops up
// over a form, no wallpaper (it makes every repaint slow to send), no screen lock.
export const SETUP = [
  `curl -fsSLo /tmp/c.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb`,
  `sudo apt-get update -qq`,
  `sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq /tmp/c.deb`,
  `sudo mkdir -p /etc/opt/chrome/policies/managed`,
  `echo '{"PasswordManagerEnabled":false,"DefaultNotificationsSetting":2,"DefaultGeolocationSetting":2,"TranslateEnabled":false,"BrowserSignin":0,"AutofillAddressEnabled":false,"AutofillCreditCardEnabled":false,"PromotionalTabsEnabled":false,"SpellcheckEnabled":false}' | sudo tee /etc/opt/chrome/policies/managed/sf.json`,
].join(' && ');
export const TIDY = `xset s off -dpms r off; for p in $(xfconf-query -c xfce4-desktop -l | grep image-style); do xfconf-query -c xfce4-desktop -p $p -s 0; done`;
export const CHROME = `setsid -f google-chrome --no-first-run --no-default-browser-check --password-store=basic --hide-crash-restore-bubble --start-maximized --user-data-dir=$HOME/.sf-chrome`;
