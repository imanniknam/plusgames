// Two languages: English (default) and Persian. t('English text', {vars}) returns the Persian version when the
// player chose Persian and a translation exists, otherwise the English text. Server error messages go through t()
// too (toast), so they are listed here by their exact English wording.
export let LANG = 'en';
export const LANGS = { en: 'English', fa: 'فارسی' };

export function setLang(l) {
  LANG = l === 'fa' ? 'fa' : 'en';
  document.documentElement.lang = LANG;
  document.documentElement.dir = LANG === 'fa' ? 'rtl' : 'ltr';
  document.querySelectorAll('[data-i18n]').forEach(el => { el.innerHTML = t(el.dataset.i18n); });
}
// the language to show before the player has picked one: Telegram's app language
export const guessLang = code => (/^fa\b/i.test(code ?? '') ? 'fa' : 'en');

// keeps a signed number such as +500 in that order inside right-to-left text (invisible Unicode isolate marks)
export const ltr = s => `⁦${s}⁩`;

export function t(s, vars) {
  let r = (LANG === 'fa' && FA[s]) || s;
  if (LANG === 'fa') r = r.replace(/\+\{\w+\}[%٪]?/g, m => ltr(m));
  if (vars) r = r.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
  return r;
}

const FA = {
  // Voice: friendly and short, always «تو», never «شما». A round is «دور», cashing out is «دریافت» (coins never leave the app).
  // No «‌ی» after a final «ه» (جایزه روزانه, not جایزه‌ی روزانه). Digits stay Latin, like balances and multipliers.

  // how fairness works (home screen)
  'How is it fair?': 'چطور مطمئن باشم منصفانه است؟',
  'The game picks a secret code (seed) for the round <b>before</b> you make any move. The mine places, keeper dives and cards all come from that code.':
    'هر دور <b>قبل از</b> اولین حرکتت یک کد مخفی (seed) می‌گیرد. جای مین‌ها، شیرجه‌های دروازه‌بان و کارت‌ها همه از همین کد درمی‌آیند.',
  'You are shown the code’s fingerprint (a SHA-256 hash) right away. It does not reveal the code, but changing even one letter of the code would change the fingerprint completely.':
    'از همان اول اثر انگشت این کد (هش SHA-256) را نشانت می‌دهیم. از روی آن نمی‌شود به کد رسید، اما اگر حتی یک حرف کد عوض شود، اثر انگشت کاملاً فرق می‌کند.',
  'When the round ends, the code itself is shown. So the result could not have been changed after you started playing.':
    'آخر دور خود کد را هم می‌بینی. پس مطمئنی که نتیجه بعد از شروع بازی دست نخورده است.',
  'To check it: after a round, open the shield button under the game and tap <b>Verify last round</b>. Your phone makes the fingerprint and the result again from the code and compares them.':
    'برای بررسی، بعد از هر دور دکمه سپر زیر بازی را بزن و <b>بررسی دور قبل</b> را انتخاب کن. گوشی‌ات اثر انگشت و نتیجه را از روی کد دوباره می‌سازد و با هم مقایسه می‌کند.',
  'Fair means the result is not tampered with. It does not mean winning and losing are equal: the multipliers include the game’s share, which grows with every step.':
    'منصفانه یعنی کسی در نتیجه دست نمی‌برد، نه اینکه شانس برد و باخت برابر باشد. سهم بازی داخل ضریب‌ها حساب شده و با هر مرحله بیشتر می‌شود.',

  // shell
  Games: 'بازی‌ها', Wallet: 'کیف پول', History: 'سوابق', Profile: 'پروفایل',
  'Mines, Penalty and Higher or Lower.<br>Fast. Fair. Exciting.': 'ماینز، پنالتی و بالاتر یا پایین‌تر<br>سریع. منصفانه. پرهیجان.',
  'YOUR FAVOURITE<br>GAMES, <span>NOW IN TELEGRAM</span>': 'بازی‌های پرهیجان<br><span>همین‌جا در تلگرام</span>',
  'Mines · Penalty · Higher or Lower<br>These games run inside Telegram.': 'ماینز · پنالتی · بالاتر یا پایین‌تر<br>این بازی‌ها فقط داخل تلگرام اجرا می‌شوند.',
  'Open in Telegram': 'ورود از تلگرام',
  'START PLAYING': 'بزن بریم', 'Start playing': 'شروع بازی', 'Predict. Play. <b>Win.</b>': 'پیش‌بینی کن. بازی کن. <b>ببر.</b>',
  'Choose your language': 'زبانت را انتخاب کن',
  Language: 'زبان',
  'Try again': 'تلاش دوباره',

  // games
  Mines: 'ماینز', Penalty: 'پنالتی', 'Higher or Lower': 'بالاتر یا پایین‌تر',
  'Find safe tiles. Avoid the mines.': 'خانه‌های امن را باز کن، به مین نخور.',
  'Pick a corner. Beat the keeper.': 'گوشه را انتخاب کن، دروازه‌بان را جا بگذار.',
  'Will the next card be higher or lower?': 'کارت بعدی بالاتر است یا پایین‌تر؟',
  'Risk & Strategy': 'ریسک و استراتژی', Football: 'فوتبال', Cards: 'کارت',
  'Mines — 3×3 board, 2 bombs. Each safe tile raises the multiplier; cash out any time.': 'ماینز: صفحه 3×3 با 2 مین. هر خانه امن ضریب را بالا می‌برد و هر وقت بخواهی جایزه‌ات را می‌گیری.',
  'Penalty — up to 5 shots; the keeper saves 1 corner in 5. Each goal raises the multiplier; cash out any time.': 'پنالتی: تا 5 ضربه. دروازه‌بان هر بار یکی از 5 گوشه را می‌بندد. هر گل ضریب را بالا می‌برد و هر وقت بخواهی جایزه‌ات را می‌گیری.',
  'Higher or Lower — guess the next card; a same rank wins both ways. Each right guess multiplies; cash out any time.': 'بالاتر یا پایین‌تر: کارت بعدی را حدس بزن. کارت هم‌ارزش در هر دو حالت برد است. هر حدس درست ضریب را بالا می‌برد و هر وقت بخواهی جایزه‌ات را می‌گیری.',

  // home
  Player: 'بازیکن',
  'Out of coins?': 'سکه‌ات تمام شد؟', "Here's {n}<br>to keep playing": '{n} سکه هدیه<br>برای ادامه بازی', 'Get +{n}': 'بگیر +{n}',
  'Daily reward · day {d} of 7': 'جایزه روزانه · روز {d} از 7', 'Free coins<br>every day': 'هر روز سکه رایگان',
  'Next in {t}': 'جایزه بعدی: {t}', 'Claim +{n}': 'بگیر +{n}', '{h}h {m}m': '{h} ساعت و {m} دقیقه',
  Leaderboard: 'رتبه‌بندی', 'Featured Games': 'بازی‌ها',
  'Round in play': 'دور نیمه‌کاره', Resume: 'ادامه', 'Play now': 'شروع',
  'Every round is provably fair.': 'نتیجه هر دور از قبل قفل شده و قابل بررسی است.', 'Lv. {n}': 'سطح {n}', 'Level {n}': 'سطح {n}', '{x} to level {n}': '{x} تا سطح {n}',

  // wallet + shop
  'Your balance': 'موجودی', 'Daily {t}': 'جایزه روزانه {t}', 'Out of coins? Get +{n}': 'سکه‌ات تمام شد؟ بگیر +{n}',
  'Buy coins': 'خرید سکه', Buy: 'خرید', Transactions: 'تراکنش‌ها', 'Loading…': 'کمی صبر کن…', 'No transactions yet': 'هنوز تراکنشی نداری',
  'Welcome bonus': 'هدیه خوش‌آمد', 'Daily bonus': 'جایزه روزانه', 'Invite reward': 'پاداش دعوت', 'Invited by a friend': 'هدیه دعوت دوست',
  'Rescue coins': 'سکه کمکی', 'Coins purchased': 'خرید سکه', 'Purchase refunded': 'لغو خرید',
  win: 'برد', bet: 'شرط', 'bet lowered': 'کاهش شرط', 'bal {n}': 'موجودی {n}', Game: 'بازی',
  coins: 'سکه', '+{n}% bonus': '+{n}% بیشتر', Popular: 'پرفروش', 'Best value': 'به‌صرفه‌ترین',
  'Open Plus Games in Telegram to buy coins': 'برای خرید سکه، پلاس گیمز را از داخل تلگرام باز کن',
  'Payment failed. You were not charged.': 'پرداخت انجام نشد و مبلغی کم نشد.',
  'Payment received. Adding your coins…': 'پرداخت انجام شد. سکه‌ها در راه‌اند…',
  '+{n} coins added': '+{n} سکه به کیف پولت اضافه شد', 'Your coins will appear in a moment': 'سکه‌ها تا چند لحظه دیگر می‌رسند',
  // crypto checkout
  'Choose how to pay': 'روش پرداخت را انتخاب کن', 'Telegram Stars': 'استارز تلگرام', 'Pay with {m}': 'پرداخت با {m}',
  'Send exactly {a} {u} on the {n} network.': 'دقیقاً {a} {u} را روی شبکه‌ی {n} بفرست.', 'Send ${a} on the {n} network.': 'مبلغ ${a} را روی شبکه‌ی {n} بفرست.',
  'You pay {n} Stars. Telegram opens its own secure payment window.': 'مبلغ {n} استارز پرداخت می‌کنی. تلگرام پنجره‌ی پرداخت امن خودش را باز می‌کند.',
  'Pay {n} Stars': 'پرداخت {n} استارز', 'Preparing your payment…': 'در حال آماده‌سازی پرداخت…',
  'Wallet address': 'آدرس کیف پول', 'Copy address': 'کپی آدرس', Copied: 'کپی شد', 'Press and hold the address to copy': 'برای کپی، آدرس را نگه دار',
  'Waiting for your payment…': 'در انتظار پرداخت شما…', 'I have paid': 'پرداخت کردم', 'Not received yet. It can take a few minutes.': 'هنوز نرسیده. ممکن است چند دقیقه طول بکشد.',
  'This payment expired. Start a new one.': 'این پرداخت منقضی شد. یک پرداخت تازه شروع کن.',
  'Coins are added automatically once the payment is confirmed. Send only on the network shown above.': 'بعد از تأیید پرداخت، سکه‌ها خودکار اضافه می‌شوند. فقط روی شبکه‌ی بالا ارسال کن.',
  'This payment method is not available': 'این روش پرداخت فعال نیست', 'Too many open payments, try again later': 'پرداخت باز زیاد است، کمی بعد دوباره امتحان کن',
  'Payment not found': 'پرداخت پیدا نشد', 'Bad payment id': 'شناسه‌ی پرداخت نامعتبر است',
  '+{n} coins! Tomorrow: +{m}': '+{n} سکه گرفتی! فردا: +{m}', '+{n} coins to get you playing again': '+{n} سکه هدیه گرفتی، ادامه بده!',
  'Invites are not available yet': 'دعوت فعلاً فعال نیست', 'Invite link copied': 'لینک دعوت کپی شد',
  '🎮 Play {games} with me! You get {n} free coins.': '🎮 بیا با هم {games} بازی کنیم! با این لینک {n} سکه رایگان می‌گیری.',

  // history
  'Game History': 'سوابق بازی', All: 'همه', 'No rounds yet — go play!': 'هنوز بازی نکرده‌ای. اولین دور را شروع کن!',
  Win: 'برد', Lose: 'باخت', '{n}/5 goals': '{n} از 5 گل', '{n} right': '{n} حدس درست', 'bet {n}': 'شرط {n}',

  // profile
  'Rounds': 'دورها', 'Win rate': 'درصد برد', Net: 'سود و زیان', Best: 'بهترین',
  'Invite friends · {n} joined': 'دعوت دوستان · {n} نفر', 'Provably fair': 'منصفانه و قابل بررسی', 'How to play': 'آموزش بازی',
  "Every round's result is fixed by a secret seed <b>before</b> you play. You see its SHA-256 fingerprint up front; when the round ends the seed is revealed.":
    'نتیجه هر دور <b>قبل از</b> شروع بازی با یک کد مخفی (seed) قفل می‌شود. اثر انگشت SHA-256 آن را از اول می‌بینی و آخر دور خود کد هم نمایش داده می‌شود.',
  'Open "Provably fair" under any game and tap <b>Verify</b>: your phone recomputes the result from the seed.':
    'زیر هر بازی دکمه سپر را بزن و <b>بررسی</b> را انتخاب کن تا گوشی‌ات نتیجه را از روی کد دوباره حساب کند.',
  'Bets are 10, 50 or 100 coins. Coins are virtual and have no cash value.': 'شرط هر دور 10، 50 یا 100 سکه است. سکه‌ها مجازی‌اند و ارزش پولی ندارند.',

  // invites
  'Invite friends': 'دعوت دوستان', 'Share my link': 'ارسال لینک دعوت', 'Your friends': 'دوستانت',
  'Your friend gets <b>+{w}</b> coins on top of the usual 1,000. You get <b>+{s}</b> when they join, and <b>+{a}</b> once they have played {r} rounds on {d} different days within {x} days.':
    'دوستت علاوه بر 1,000 سکه همیشگی <b>+{w}</b> سکه هدیه می‌گیرد. تو هم با عضو شدنش <b>+{s}</b> می‌گیری و وقتی در {x} روز اول، {r} دور در {d} روز مختلف بازی کرد، <b>+{a}</b> دیگر.',
  '+{n} earned': '+{n} گرفتی', Expired: 'منقضی شد', '{n}/{m} rounds': '{n} از {m} دور', 'joined {t}': 'عضویت: {t}',
  ' · over the monthly limit': ' · بیشتر از سقف ماهانه', 'No friends yet: share your link!': 'هنوز کسی نیامده. لینکت را برای دوستانت بفرست!',

  // leaderboard
  '🏆 This week': '🏆 برترین‌های هفته', 'by virtual profit · resets Saturday': 'بر اساس سود سکه · شنبه‌ها از نو', ' (you)': ' (تو)',
  '{n} rounds': '{n} دور', 'No players yet': 'هنوز کسی در جدول نیست',

  // time
  'just now': 'همین حالا', '{n}m ago': '{n} دقیقه پیش', '{n}h ago': '{n} ساعت پیش',

  // shared game UI
  Bet: 'شرط', 'Current multiplier': 'ضریب فعلی', 'You won': 'بردی', 'Cash out': 'دریافت', Play: 'شروع', 'Play again': 'یک دور دیگر',
  'Not enough coins': 'سکه کافی نداری', Multiplier: 'ضریب', 'Pays ({n})': 'جایزه ({n})', Hash: 'هش', Seed: 'کد مخفی',
  'Coins are virtual and have no cash value.': 'سکه‌ها مجازی‌اند و ارزش پولی ندارند.',
  'Verify last round': 'بررسی دور قبل',
  'The outcome is fixed by a secret seed before you play. You see its SHA-256 now; the seed is revealed after the round so you can check nothing changed.':
    'نتیجه قبل از شروع با یک کد مخفی قفل می‌شود. هش SHA-256 آن را همین حالا می‌بینی و آخر دور خود کد را هم، تا مطمئن شوی چیزی عوض نشده.', 'Place a bet to get a round hash': 'با شروع دور، هش آن اینجا می‌آید',
  'Choose your bet: {bets} coins.': 'مقدار شرط را انتخاب کن: {bets} سکه.',
  '✅ Verified: seed matches its hash, {what}': '✅ تأیید شد: کد با هش یکی است، {what}', '❌ Mismatch!': '❌ مطابقت ندارد!',
  Close: 'بستن', 'Lower bet': 'شرط کمتر', 'Raise bet': 'شرط بیشتر', 'Bet amount': 'مقدار شرط',
  'BIG WIN!': 'برد بزرگ!', 'MAX WIN!': 'بالاترین جایزه!', 'TOP WIN!': 'برد عالی!', 'PERFECT 5/5!': '5 از 5، بی‌نقص!',

  // mines
  Bomb: 'مین', Safe: 'امن', 'Tile {n}': 'خانه {n}', '{m} mines in {c} tiles': '{m} مین در {c} خانه', '{k} of {n} safe tiles': '{k} از {n} خانه امن',
  'Open a random tile': 'باز کردن یک خانه شانسی',
  'Cashed at': 'ضریب نهایی', 'Boom!': 'بوم!', 'Safe tiles': 'خانه امن', 'Next pick': 'خانه بعد', 'Pick a tile': 'یک خانه را باز کن',
  '{m} bombs hide among {c} tiles. Every safe tile raises the multiplier.': '{m} مین بین {c} خانه پنهان شده. هر خانه امن ضریب را بالا می‌برد.',
  'Cash out any time after the first safe tile. Hit a bomb and the bet is lost.': 'از اولین خانه امن به بعد هر وقت بخواهی جایزه‌ات را بگیر. اگر مین بترکد، شرط از دست می‌رود.',
  'Clear all {n} safe tiles to win the top prize automatically.': 'اگر هر {n} خانه امن را باز کنی، بالاترین جایزه خودکار به حسابت می‌آید.',
  'The bombs are placed by a secret seed <b>before</b> you play. You see its SHA-256 fingerprint now; the seed is revealed when the round ends, so you can check nothing changed.':
    'جای مین‌ها <b>قبل از</b> شروع بازی با یک کد مخفی قفل می‌شود. اثر انگشت SHA-256 آن را همین حالا می‌بینی و آخر دور خود کد را هم، تا مطمئن شوی چیزی عوض نشده.',

  // penalty
  Saved: 'مهار شد', Goals: 'گل', 'Next goal': 'گل بعد', 'Tap a corner': 'یک گوشه را انتخاب کن', 'per shot': 'هر ضربه',
  '{k} goals of {n}': '{k} گل از {n}', 'Shoot {z}': 'شوت به {z}', 'Shoot a random corner': 'شوت به یک گوشه شانسی',
  'top left': 'بالا چپ', 'top right': 'بالا راست', middle: 'وسط', 'bottom left': 'پایین چپ', 'bottom right': 'پایین راست',
  'Goal chance 80 percent per shot': 'شانس گل در هر ضربه 80 درصد',
  'GOAL!': 'گل!', 'SAVED!': 'مهار شد!',
  'Choose your bet: {bets} coins, and press Play.': 'مقدار شرط را انتخاب کن ({bets} سکه) و «شروع» را بزن.',
  'Tap one of the {n} glowing corners to shoot. Each goal raises the multiplier.': 'روی یکی از {n} گوشه نورانی بزن تا شوت کنی. هر گل ضریب را بالا می‌برد.',
  'The keeper dives to one corner per shot. Shoot where he goes and the bet is lost.': 'دروازه‌بان در هر ضربه به یک گوشه شیرجه می‌زند. اگر توپ را همان‌جا بزنی، شرط از دست می‌رود.',
  'Where you aim does not change your chances: every shot scores 4 times in 5.': 'جایی که می‌زنی شانست را عوض نمی‌کند: هر ضربه از هر 5 بار، 4 بار گل می‌شود.',
  'Cash out after any goal. Five goals pay the top prize automatically.': 'بعد از هر گل می‌توانی جایزه‌ات را بگیری. با 5 گل، بالاترین جایزه خودکار به حسابت می‌آید.',
  "The keeper's five dives are fixed by a secret seed <b>before</b> your first shot. You see its SHA-256 fingerprint now; the seed is revealed when the round ends, so you can check nothing changed.":
    'هر 5 شیرجه دروازه‌بان <b>قبل از</b> اولین ضربه با یک کد مخفی قفل می‌شود. اثر انگشت SHA-256 آن را همین حالا می‌بینی و آخر دور خود کد را هم.',

  // higher or lower
  'Wrong guess': 'حدس اشتباه', 'Right guesses': 'حدس درست', Guesses: 'حدس‌ها', 'Make your guess': 'حدست را بزن',
  Deal: 'پخش کارت', 'Deal again': 'دور جدید', 'Higher or same': 'بالاتر یا برابر', 'Lower or same': 'پایین‌تر یا برابر',
  Higher: 'بالاتر', Lower: 'پایین‌تر', Same: 'برابر', '{n}% chance': 'شانس {n}%', 'Skip card': 'رد کردن کارت', 'Skip card · {n} left': 'رد کردن کارت · {n} بار دیگر',
  'Ace high': 'آس از همه بالاتر', 'Cards played': 'کارت‌های این دور', 'Cards 2 to Ace': 'کارت‌ها از 2 تا آس', 'Deal to get a round hash': 'با پخش کارت، هش دور اینجا می‌آید',
  'Choose your bet: {bets} coins, and press Deal. A card is turned face up.': 'مقدار شرط را انتخاب کن ({bets} سکه) و «پخش کارت» را بزن تا اولین کارت رو شود.',
  'Guess whether the next card is <b>higher or same</b>, or <b>lower or same</b>. A same rank wins either way.': 'حدس بزن کارت بعدی <b>بالاتر یا برابر</b> است یا <b>پایین‌تر یا برابر</b>. کارت هم‌ارزش در هر دو حالت برد است.',
  '2 is the lowest card and Ace the highest; suits do not matter. On an Ace you pick "Same" or "Lower"; on a 2, "Same" or "Higher".': '2 پایین‌ترین و آس بالاترین کارت است و خال مهم نیست. روی آس بین «برابر» و «پایین‌تر» انتخاب می‌کنی و روی 2 بین «برابر» و «بالاتر».',
  'Each button shows its chance and the multiplier you reach if right. Every right guess multiplies; a wrong one loses the bet.': 'روی هر دکمه شانس و ضریبی که با حدس درست می‌گیری نوشته شده. هر حدس درست ضریب را بالا می‌برد و با حدس اشتباه شرط از دست می‌رود.',
  'Every card is drawn from a fresh deck, so counting cards does not help. You may skip a card {n} times per round.': 'هر کارت از یک دسته تازه کشیده می‌شود، پس شمردن کارت‌ها فایده‌ای ندارد. در هر دور {n} بار می‌توانی کارت را رد کنی.',
  'Cash out after any right guess. The round ends by itself after {g} right guesses or a {c}-coin win.': 'بعد از هر حدس درست می‌توانی جایزه‌ات را بگیری. دور بعد از {g} حدس درست یا رسیدن به {c} سکه خودکار تمام می‌شود.',
  'Every card of the round is fixed by a secret seed <b>before</b> the first card is shown. You see its SHA-256 fingerprint now; the seed is revealed when the round ends, so you can check no card changed.':
    'همه کارت‌های دور <b>قبل از</b> رو شدن اولین کارت با یک کد مخفی قفل می‌شوند. اثر انگشت SHA-256 آن را همین حالا می‌بینی و آخر دور خود کد را هم.',

  // server and network messages
  'Connection lost — check your network': 'اتصال قطع شد. اینترنتت را چک کن', 'Something went wrong': 'یک مشکلی پیش آمد',
  'Server error, try again': 'خطای سرور. دوباره امتحان کن', 'Open the game from Telegram': 'بازی را از داخل تلگرام باز کن',
  'No active round': 'دور فعالی نداری', 'Round already finished': 'این دور تمام شده',
  'Bet must be 10, 50 or 100': 'شرط فقط 10، 50 یا 100 سکه است', 'Slow down a little': 'یک کم آرام‌تر!',
  'Finish your round first': 'اول دور فعلی‌ات را تمام کن', 'Finish your Mines round first': 'اول دور ماینز را تمام کن',
  'Finish your Penalty round first': 'اول دور پنالتی را تمام کن', 'Finish your Higher or Lower round first': 'اول دور بالاتر یا پایین‌تر را تمام کن',
  'Open at least one tile first': 'اول حداقل یک خانه را باز کن', 'Score at least one goal first': 'اول حداقل یک گل بزن',
  'Make at least one right guess first': 'اول حداقل یک حدس درست بزن', 'No skips left this round': 'در این دور دیگر نمی‌توانی کارت رد کنی',
  'Pick a corner': 'یک گوشه را انتخاب کن', 'Daily bonus already claimed': 'جایزه امروز را گرفته‌ای. فردا برگرد!',
  'You still have coins to play': 'هنوز سکه برای بازی داری', 'Rescue coins are not ready yet': 'سکه کمکی هنوز آماده نیست',
  'Payment is unavailable right now, try again': 'پرداخت فعلاً در دسترس نیست. کمی بعد امتحان کن', 'Unknown coin pack': 'این بسته سکه وجود ندارد',

  // real money: dollar wallet (cash + bonus), deposits and the first-deposit bonus
  Deposit: 'واریز', 'Deposit now': 'همین حالا واریز کن', Cash: 'نقد', Bonus: 'بونوس', '{w} {n}': '{w} {n}',
  'Bonus received': 'بونوس گرفتی', 'Bonus turned into cash': 'بونوس به پول نقد تبدیل شد', 'Bonus ended': 'بونوس تمام شد',
  'Withdraw · coming soon': 'برداشت · به‌زودی',
  'Bonus {n}': 'بونوس {n}', '{d} days left': '{d} روز مانده', 'Wagered {a} of {b}': '{a} از {b} شرط گردش انجام شده',
  'Bets of up to {m} while the bonus is active. When the wagering is done, your bonus becomes cash (up to {c}).':
    'تا وقتی بونوس فعال است هر شرط حداکثر {m} است. وقتی شرط گردش کامل شد، بونوست به پول نقد تبدیل می‌شود (تا سقف {c}).',
  'Welcome offer': 'هدیه خوش‌آمد', '{p}% bonus on your<br>first deposit': '{p}٪ بونوس روی<br>اولین واریزت',
  'Up to {m}. Deposit at least {d}. Bet {w}x the bonus within {n} days to turn it into cash.':
    'تا سقف {m}. حداقل واریز {d}. برای تبدیل به پول نقد، ظرف {n} روز {w} برابر بونوس شرط ببند.',
  '{n} deposited': '{n} به کیف پولت واریز شد', '+{n} bonus': '+{n} بونوس', 'Full bonus': 'بونوس کامل',
  'Your first deposit gets a {p}% bonus, up to {m}.': 'اولین واریزت {p}٪ بونوس می‌گیرد، تا سقف {m}.',
  'From {a} to {b} per deposit. Real-money play is for 21+ only.': 'هر واریز از {a} تا {b}. بازی با پول واقعی فقط برای بالای ۲۱ سال است.',
  'Deposits are not available right now.': 'واریز فعلاً در دسترس نیست.',
  'Your dollars are added automatically once the payment is confirmed. Send only on the network shown above.':
    'به‌محض تأیید پرداخت، دلارها خودکار به کیف پولت اضافه می‌شوند. فقط روی شبکه‌ای که بالا نوشته شده بفرست.',
  '🎮 Play {games} with me! Your first deposit gets a {p}% bonus, up to {m}.': '🎮 بیا با هم {games} بازی کنیم! اولین واریزت {p}٪ بونوس می‌گیرد، تا سقف {m}.',
  'You get a <b>{r}</b> bonus when a friend deposits at least {d} and plays it through within {x} days of joining. Your friend gets the usual first-deposit bonus.':
    'وقتی دوستت ظرف {x} روز از عضویتش دست‌کم {d} واریز کند و همان مبلغ را بازی کند، <b>{r}</b> بونوس می‌گیری. دوستت هم بونوس معمول اولین واریز را می‌گیرد.',
  '{n} bonus earned': '{n} بونوس گرفتی', 'Deposited · playing': 'واریز کرده · در حال بازی', 'No deposit yet': 'هنوز واریز نکرده',
  'Bets are {bets}. You play with real US dollars: 21+ only. Play responsibly.': 'مبلغ شرط‌ها: {bets}. با دلار واقعی آمریکا بازی می‌کنی و فقط بالای ۲۱ سال مجاز است. مسئولانه بازی کن.',
  'by profit · resets Saturday': 'بر اساس سود · شنبه‌ها از نو',
  'Choose your bet: {bets}.': 'مقدار شرط را انتخاب کن: {bets}.',
  'Choose your bet: {bets}, and press Play.': 'مقدار شرط را انتخاب کن ({bets}) و «شروع» را بزن.',
  'Choose your bet: {bets}, and press Deal. A card is turned face up.': 'مقدار شرط را انتخاب کن ({bets}) و «پخش کارت» را بزن تا اولین کارت رو شود.',
  'Cash out after any right guess. The round ends by itself after {g} right guesses or a ${c} win.':
    'بعد از هر حدس درست می‌توانی جایزه‌ات را بگیری. دور بعد از {g} حدس درست یا رسیدن به ${c} برد خودکار تمام می‌شود.',
  'Not enough balance': 'موجودی کافی نداری',
  'Max bet is $5 while your bonus is active': 'تا وقتی بونوس فعال است، حداکثر شرط ۵ دلار است',
  'Bet must be a whole amount from $1 to $100': 'مبلغ شرط باید یک عدد رُند بین $1 تا $100 باشد',
  'Deposit must be a whole amount from $10 to $1000': 'مبلغ واریز باید عددی صحیح از ۱۰ تا ۱۰۰۰ دلار باشد',
  'Type a bet from {a} to {b}': 'مبلغ شرط را از {a} تا {b} وارد کن',
  'Bets are from {a} to {b}': 'شرط باید از {a} تا {b} باشد',
  'Real US dollars, 21+ only. Play responsibly.': 'دلار واقعی آمریکا، فقط بالای ۲۱ سال. مسئولانه بازی کن.',
  Bombs: 'بمب‌ها', Top: 'حداکثر',
  'Top multiplier with {m} bombs': 'بیشترین ضریب با {m} بمب',
  'Pick how many bombs hide among the {c} tiles: {a} to {b}. More bombs, bigger multipliers.':
    'انتخاب کن چند بمب بین {c} خانه پنهان باشد: از {a} تا {b}. بمب بیشتر، ضریب بزرگ‌تر.',
  'Bombs must be from 2 to 8': 'تعداد بمب‌ها باید از ۲ تا ۸ باشد',

  // withdrawals (player)
  Withdraw: 'برداشت', Withdrawal: 'برداشت', 'Withdrawal returned': 'برگشت برداشت',
  'Waiting for review': 'در انتظار بررسی', Processing: 'در حال انجام', Sent: 'ارسال شد',
  'Not approved · money returned': 'تأیید نشد · پول برگشت', 'Cancelled · money returned': 'لغو شد · پول برگشت',
  'Past withdrawals': 'برداشت‌های قبلی', Fee: 'کارمزد', 'You receive': 'دریافتی تو', Network: 'شبکه',
  'Minimum {m}. Fee {f}, free from {x}.': 'حداقل {m}. کارمزد {f}، از {x} به بالا رایگان.', 'Not enough cash': 'موجودی نقد کافی نیست',
  'Cancel and keep the money here': 'لغو کن و پول بماند', 'We check every withdrawal before it is sent.': 'هر برداشت قبل از ارسال بررسی می‌شود.',
  'Withdrawals are not available right now.': 'برداشت فعلاً در دسترس نیست.',
  'Make a deposit first. Withdrawals go out on the network you deposited with.': 'اول واریز کن. برداشت روی همان شبکه‌ای انجام می‌شود که با آن واریز کرده‌ای.',
  'Bet {n} more before you can withdraw. Every deposit has to be played once.': 'برای برداشت باید {n} دیگر شرط ببندی. هر واریز باید یک بار بازی شود.',
  'Withdrawals are not available on your deposit network yet.': 'برداشت روی شبکه‌ی واریز تو هنوز فعال نیست.',
  'You need at least {m} in cash to withdraw.': 'برای برداشت دست‌کم {m} موجودی نقد لازم است.',
  'Withdrawing cancels your bonus of {n}. It does not come back if you cancel the withdrawal.': 'با برداشت، بونوس {n} تو لغو می‌شود و اگر برداشت را لغو کنی هم برنمی‌گردد.',
  'Check the address carefully. Money sent to a wrong address cannot be recovered.': 'آدرس را با دقت چک کن. پولی که به آدرس اشتباه برود برنمی‌گردد.',
  'Confirm withdrawal': 'تأیید برداشت', Change: 'تغییر', 'Cash you can withdraw': 'موجودی قابل برداشت',
  'Your wallet address': 'آدرس کیف پول تو', 'Amount in dollars': 'مبلغ به دلار', Continue: 'ادامه',
  'Withdrawal requested': 'درخواست برداشت ثبت شد', 'Withdrawal cancelled': 'برداشت لغو شد',
  'This wallet address is not valid': 'آدرس کیف پول درست نیست', 'The minimum withdrawal is $10': 'حداقل برداشت ۱۰ دلار است',
  'Enter an amount in dollars': 'مبلغ را به دلار وارد کن', 'You already have a withdrawal in progress': 'یک برداشت در حال انجام داری',
  'Withdraw on the network you deposited with': 'روی همان شبکه‌ای برداشت کن که با آن واریز کرده‌ای',
  'Withdrawals are not available on this network': 'برداشت روی این شبکه فعال نیست',
  'This withdrawal can no longer be cancelled': 'این برداشت دیگر قابل لغو نیست',
  'Added by Plus Games': 'افزوده‌شده توسط پلاس گیمز', 'Adjusted by Plus Games': 'اصلاح‌شده توسط پلاس گیمز',
  'Your account is restricted. Contact support.': 'حسابت محدود شده است. با پشتیبانی تماس بگیر.',
  // withdrawals (admin)
  'Withdrawal requests': 'درخواست‌های برداشت', 'Taken from balance': 'کم‌شده از موجودی', 'Deposited in total': 'مجموع واریز', 'Paid out before': 'برداشت‌های قبلی', Asked: 'زمان درخواست',
  'First payout to this address': 'اولین پرداخت به این آدرس', '⚠ {n} other players have used this address': '⚠ {n} بازیکن دیگر هم از این آدرس استفاده کرده‌اند',
  'Waiting for your approval': 'منتظر تأیید تو', 'Not paid · the gateway refused it': 'پرداخت نشد · درگاه رد کرد', 'Unclear · it may already be paid': 'نامعلوم · شاید پرداخت شده باشد', 'Sending…': 'در حال ارسال…',
  'Approve and send {n}': 'تأیید و ارسال {n}', 'Reject and refund': 'رد و برگشت پول', 'Try sending {n} again': 'ارسال دوباره {n}',
  'Check the gateway panel before choosing. Choosing wrong pays twice or not at all.': 'قبل از انتخاب، پنل درگاه را چک کن. انتخاب اشتباه یعنی دو بار پرداخت یا هیچ پرداختی.',
  'The panel shows it was paid': 'در پنل پرداخت شده', 'The panel shows it was not paid': 'در پنل پرداخت نشده',
  'Tap again to confirm': 'برای تأیید دوباره بزن', 'No open withdrawals': 'برداشت بازی وجود ندارد',
  'Not paid': 'پرداخت نشد', 'Unclear · check the gateway panel': 'نامعلوم · پنل درگاه را چک کن', Refunded: 'پول برگشت',
  'This withdrawal is already being handled': 'این برداشت در حال رسیدگی است', 'No payout token is set for this network': 'توکن برداشت این شبکه تنظیم نشده',

  // free demo mode
  Real: 'واقعی', Demo: 'دمو', 'Demo mode': 'حالت دمو', 'Demo coins': 'سکه‌های دمو', 'Free demo coins': 'سکه‌های رایگان دمو',
  'Playing with free demo coins. Tap to play with real money.': 'داری با سکه رایگان دمو بازی می‌کنی. برای بازی با پول واقعی بزن.',
  'Playing with real money. Tap to play with free demo coins.': 'داری با پول واقعی بازی می‌کنی. برای بازی با سکه رایگان بزن.',
  'Demo mode: you are playing with free coins': 'حالت دمو: داری با سکه رایگان بازی می‌کنی', 'Real money mode': 'حالت پول واقعی',
  'You are playing with free coins. They are only for practice: they cannot be deposited, withdrawn or turned into money.': 'داری با سکه رایگان بازی می‌کنی. این سکه‌ها فقط برای تمرین‌اند: واریز، برداشت یا تبدیل به پول نمی‌شوند.',
  'Play for real': 'بازی با پول واقعی', 'Try it for free': 'رایگان امتحان کن', 'Play free': 'بازی رایگان',
  'Play every game with {n} free demo coins. No deposit needed.': 'همه بازی‌ها را با {n} سکه رایگان دمو بازی کن. واریز لازم نیست.',
  'Get free coins': 'سکه رایگان بگیر', 'Not enough coins': 'سکه کافی نداری', 'Get {n} free coins': '{n} سکه رایگان بگیر', '{n} free coins added': '{n} سکه رایگان اضافه شد',
  'Demo coins are only for practice. They cannot be deposited, withdrawn or turned into money. When they run out, you can get {n} new ones for free.':
    'سکه‌های دمو فقط برای تمرین‌اند. واریز، برداشت یا تبدیل به پول نمی‌شوند. وقتی تمام شدند، می‌توانی دوباره {n} سکه رایگان بگیری.',
  'Not available in demo mode. Switch to real money first.': 'در حالت دمو در دسترس نیست. اول به پول واقعی برگرد.',
  'You still have coins to play with': 'هنوز سکه برای بازی داری',
};
