import type {
  EventSummary,
  LocalizedNameValue,
  PublicTicketStatusResponse,
} from '@vamos/contracts';
import { formatOdds } from '@vamos/core';
import type { InlineButton, ReplyMarkup } from './client';

/**
 * What the Telegram bot says (pure: no I/O, unit tested). Plain text only. English and Amharic,
 * by the language of the player's Telegram app; the Amharic wording waits for a native speaker's
 * review like the rest of the Amharic texts.
 */

export type BotLocale = 'en' | 'am';

/** The bot's language for a Telegram language_code ("am", "am-ET"…): Amharic or English. */
export function botLocale(languageCode: string | undefined): BotLocale {
  return languageCode?.toLowerCase().startsWith('am') === true ? 'am' : 'en';
}

const TEXT = {
  en: {
    welcome:
      'Welcome to Nahubet. See today’s matches, live matches and the top leagues here, then bet on the website.',
    alertsOnly: 'This bot sends alerts only.',
    menuToday: 'Today',
    menuLive: 'Live',
    menuTop: 'Top matches',
    menuLeagues: 'Top leagues',
    titleToday: 'Today’s matches',
    titleLive: 'Live now',
    titleTop: 'Top matches',
    titleLeague: 'Matches',
    chooseLeague: 'Choose a league:',
    noMatches: 'No matches to show right now.',
    unavailable: 'Matches are not available right now. Try again in a minute.',
    open: 'Open',
    more: 'more options',
    footer: '21+ only. Bet responsibly.',
    demo: 'DEMO: play money only.',
    help: 'Commands: /today, /live, /top, /leagues, /ticket <number>, /deposit, /share, /id',
    chatId: 'This chat’s id:',
    live: 'LIVE',
    statusTitle: 'Nahubet status',
    statusLastSms: 'Last SMS from the handset',
    statusReview: 'SMS waiting for staff',
    statusPayouts: 'Manual payouts open',
    statusNever: 'never',
    statusUnavailable: 'Status is not available right now.',
    menuReset: 'Forgot PIN',
    resetAsk:
      'To get a code for a new PIN, share your phone number with the button below. It must be the number of your Nahubet account.',
    resetButton: 'Share my phone number',
    resetNotOwn: 'Please share your own number with the button below.',
    resetNoAccount: 'No Nahubet account uses this number. You can register on the website.',
    resetLimited: 'Too many codes were asked for this number. Try again in an hour.',
    resetCooldown:
      'A code was sent a moment ago. Use it, or wait {seconds} seconds and ask again (a new code replaces the old one).',
    resetUnavailable: 'The code cannot be sent right now. Try again in a minute.',
    resetCode:
      'Your Nahubet code: {code}\nIt is valid for 5 minutes. Never share it with anyone, not even Nahubet staff.\nOn the website, enter it with your phone number and choose a new PIN. A newer code replaces this one: always use the newest.',
    resetOpen: 'Choose a new PIN',
    menuShare: 'Share with friends',
    shareText: 'Nahubet on Telegram: today’s matches, live scores and odds. Join here:',
    shareIntro: 'Invite your friends: tap the button and choose who to send the Nahubet bot to.',
    ticketAsk:
      'Send /ticket and the number printed under the barcode, for example: /ticket K7MX9P2A',
    ticketNotFound: 'No shop ticket has this number. Check the number under the barcode.',
    ticketUnavailable: 'The ticket cannot be checked right now. Try again in a minute.',
    ticketTitle: 'Ticket {number}',
    ticketOpen: 'Not settled yet: its matches are still to be played.',
    ticketLost: 'This ticket lost.',
    ticketPayable: 'It won: {amount}. Collect it at {shop}, with the ticket and its payout code.',
    ticketCashback:
      'It lost, with a cashback of {amount}. Collect it at {shop}, with the ticket and its payout code.',
    ticketPaid: 'Paid ({amount}).',
    ticketExpired: 'It expired without being collected.',
    ticketCancelled: 'This ticket was cancelled.',
    menuDeposit: 'Deposit problem',
    depositAsk:
      'Money you sent is not in your Nahubet balance? First share your phone number with the button below: it must be the number of your Nahubet account.',
    depositDetails:
      'Now send the amount, how you paid (telebirr, CBE or Chapa) and the reference from the SMS, in one message. For example: 500 telebirr CK51X2QZ',
    depositDetailsAgain:
      'Please send the amount first, then how you paid and the reference. For example: 500 telebirr CK51X2QZ',
    depositFiled:
      'Thank you. We are checking your payment of {amount} and will credit it once we find it. You can also follow it on the website: Deposit → My deposit did not arrive.',
    depositExists: 'You already reported this payment. We are checking it.',
    depositTooMany: 'You have reported several payments already. We will answer them first.',
    depositUnavailable: 'Your report cannot be taken right now. Try again in a minute.',
  },
  am: {
    welcome:
      'ወደ ናሁቤት እንኳን ደህና መጡ። የዛሬ ጨዋታዎችን፣ የቀጥታ ጨዋታዎችን እና ምርጥ ሊጎችን እዚህ ይመልከቱ፣ ከዚያ በድረ-ገጹ ላይ ይወራረዱ።',
    alertsOnly: 'ይህ ቦት ማሳወቂያዎችን ብቻ ይልካል።',
    menuToday: 'ዛሬ',
    menuLive: 'ቀጥታ',
    menuTop: 'ምርጥ ጨዋታዎች',
    menuLeagues: 'ምርጥ ሊጎች',
    titleToday: 'የዛሬ ጨዋታዎች',
    titleLive: 'አሁን በቀጥታ',
    titleTop: 'ምርጥ ጨዋታዎች',
    titleLeague: 'ጨዋታዎች',
    chooseLeague: 'ሊግ ይምረጡ፦',
    noMatches: 'አሁን የሚታይ ጨዋታ የለም።',
    unavailable: 'ጨዋታዎች አሁን አይገኙም። ከአንድ ደቂቃ በኋላ እንደገና ይሞክሩ።',
    open: 'ክፈት',
    more: 'ተጨማሪ አማራጮች',
    footer: 'ዕድሜ 21+ ብቻ። በኃላፊነት ይወራረዱ።',
    demo: 'ማሳያ፦ የጨዋታ ገንዘብ ብቻ።',
    help: 'ትዕዛዞች፦ /today, /live, /top, /leagues, /ticket <ቁጥር>, /deposit, /share, /id',
    chatId: 'የዚህ ውይይት መለያ፦',
    live: 'ቀጥታ',
    statusTitle: 'የናሁቤት ሁኔታ',
    statusLastSms: 'ከስልኩ የመጣ የመጨረሻ ኤስኤምኤስ',
    statusReview: 'ሰራተኛ የሚጠብቁ ኤስኤምኤሶች',
    statusPayouts: 'ክፍት የእጅ ክፍያዎች',
    statusNever: 'በጭራሽ',
    statusUnavailable: 'ሁኔታው አሁን አይገኝም።',
    menuReset: 'ፒን ረሳሁ',
    resetAsk: 'አዲስ ፒን ለማዘጋጀት ኮድ ለማግኘት፣ ከታች ባለው ቁልፍ ስልክ ቁጥርዎን ያጋሩ። የናሁቤት መለያዎ ቁጥር መሆን አለበት።',
    resetButton: 'ስልክ ቁጥሬን አጋራ',
    resetNotOwn: 'እባክዎ ከታች ባለው ቁልፍ የራስዎን ቁጥር ያጋሩ።',
    resetNoAccount: 'በዚህ ቁጥር የናሁቤት መለያ የለም። በድረ-ገጹ ላይ መመዝገብ ይችላሉ።',
    resetLimited: 'ለዚህ ቁጥር ብዙ ኮዶች ተጠይቀዋል። ከአንድ ሰዓት በኋላ እንደገና ይሞክሩ።',
    resetCooldown: 'ኮድ አሁን ተልኳል። ይጠቀሙበት፣ ወይም {seconds} ሰከንድ ጠብቀው እንደገና ይጠይቁ (አዲስ ኮድ አሮጌውን ይተካል)።',
    resetUnavailable: 'ኮዱ አሁን ሊላክ አይችልም። ከአንድ ደቂቃ በኋላ እንደገና ይሞክሩ።',
    resetCode:
      'የናሁቤት ኮድዎ፦ {code}\nለ5 ደቂቃ ያገለግላል። ለማንም አያጋሩ፣ ለናሁቤት ሰራተኞችም ቢሆን።\nበድረ-ገጹ ላይ ከስልክ ቁጥርዎ ጋር ያስገቡትና አዲስ ፒን ይምረጡ። አዲስ ኮድ ይህን ይተካል፤ ሁልጊዜ የመጨረሻውን ይጠቀሙ።',
    resetOpen: 'አዲስ ፒን ይምረጡ',
    menuShare: 'ለጓደኞችዎ ያጋሩ',
    shareText: 'ናሁቤት በቴሌግራም፦ የዛሬ ጨዋታዎች፣ የቀጥታ ውጤቶችና ዕድሎች። እዚህ ይቀላቀሉ፦',
    shareIntro: 'ጓደኞችዎን ይጋብዙ፦ ቁልፉን ይጫኑና የናሁቤትን ቦት ለማን እንደሚልኩ ይምረጡ።',
    // Amharic below: a native speaker still has to review this wording.
    ticketAsk: '/ticket እና ከባርኮዱ በታች ያለውን ቁጥር ይላኩ፤ ለምሳሌ፦ /ticket K7MX9P2A',
    ticketNotFound: 'በዚህ ቁጥር የሱቅ ትኬት የለም። ከባርኮዱ በታች ያለውን ቁጥር ያረጋግጡ።',
    ticketUnavailable: 'ትኬቱ አሁን ሊረጋገጥ አይችልም። ከአንድ ደቂቃ በኋላ እንደገና ይሞክሩ።',
    ticketTitle: 'ትኬት {number}',
    ticketOpen: 'ገና አልተወሰነም፤ ጨዋታዎቹ ገና ይካሄዳሉ።',
    ticketLost: 'ይህ ትኬት ተሸንፏል።',
    ticketPayable: 'አሸንፏል፦ {amount}። በ{shop} ከትኬቱና ከክፍያ ኮዱ ጋር ይቀበሉ።',
    ticketCashback: 'ተሸንፏል፤ ካሽባክ {amount} አለው። በ{shop} ከትኬቱና ከክፍያ ኮዱ ጋር ይቀበሉ።',
    ticketPaid: 'ተከፍሏል ({amount})።',
    ticketExpired: 'ሳይወሰድ ጊዜው አልፏል።',
    ticketCancelled: 'ይህ ትኬት ተሰርዟል።',
    menuDeposit: 'የገቢ ገንዘብ ችግር',
    depositAsk:
      'የላኩት ገንዘብ በናሁቤት ቀሪ ሂሳብዎ ላይ የለም? መጀመሪያ ከታች ባለው ቁልፍ ስልክ ቁጥርዎን ያጋሩ፤ የናሁቤት መለያዎ ቁጥር መሆን አለበት።',
    depositDetails:
      'አሁን መጠኑን፣ እንዴት እንደከፈሉ (ቴሌብር፣ CBE ወይም ቻፓ) እና ከኤስኤምኤሱ ያለውን ማጣቀሻ በአንድ መልእክት ይላኩ። ለምሳሌ፦ 500 telebirr CK51X2QZ',
    depositDetailsAgain:
      'እባክዎ መጀመሪያ መጠኑን፣ ከዚያ እንዴት እንደከፈሉ እና ማጣቀሻውን ይላኩ። ለምሳሌ፦ 500 telebirr CK51X2QZ',
    depositFiled:
      'እናመሰግናለን። የ{amount} ክፍያዎን እያረጋገጥን ነው፤ ስናገኘው እናስገባዋለን። በድረ-ገጹ ላይም መከታተል ይችላሉ፦ ገቢ → ያስገባሁት ገንዘብ አልደረሰም።',
    depositExists: 'ይህን ክፍያ አስቀድመው ሪፖርት አድርገዋል። እያረጋገጥነው ነው።',
    depositTooMany: 'ብዙ ክፍያዎችን አስቀድመው ሪፖርት አድርገዋል። መጀመሪያ እነሱን እንመልሳለን።',
    depositUnavailable: 'ሪፖርትዎ አሁን ሊወሰድ አይችልም። ከአንድ ደቂቃ በኋላ እንደገና ይሞክሩ።',
  },
} as const;

export type BotText = Record<keyof (typeof TEXT)['en'], string>;

export function textOf(locale: BotLocale): BotText {
  return TEXT[locale];
}

function name(value: LocalizedNameValue, locale: BotLocale): string {
  return (locale === 'am' ? value.am : undefined) ?? value.en;
}

/** HH:MM in Addis Ababa (UTC+3, no daylight saving), the time players read. */
export function addisTime(iso: string): string {
  const t = new Date(Date.parse(iso) + 3 * 60 * 60_000);
  return `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
}

/** One match: time (or live minute and score), teams, the main market's prices, more options. */
export function matchLine(event: EventSummary, locale: BotLocale): string {
  const t = textOf(locale);
  const when =
    event.status === 'live'
      ? `${t.live}${event.liveMinute === null ? '' : ` ${event.liveMinute}'`}${
          event.score === null ? '' : ` ${event.score.home}-${event.score.away}`
        }`
      : addisTime(event.startTime);
  const teams = `${name(event.home.name, locale)} v ${name(event.away.name, locale)}`;
  const market = event.mainMarket;
  const prices =
    market === null || market.status !== 'open'
      ? ''
      : market.selections
          .filter((selection) => selection.open)
          .map((selection) => `${selection.code.toUpperCase()} ${formatOdds(selection.oddsMilli)}`)
          .join(' · ');
  const options = event.optionCount ?? 0;
  const more = options > 0 ? ` (+${options} ${t.more})` : '';
  return `${when}  ${teams}${prices === '' ? '' : `\n   ${prices}`}${more}`;
}

/** At most this many matches per message (a message holds 4096 characters). */
export const MAX_MATCHES_PER_MESSAGE = 10;

export interface BotMessage {
  text: string;
  replyMarkup?: ReplyMarkup;
}

/** The website's page of an event. */
export function eventUrl(webUrl: string, eventId: string): string {
  return `${webUrl.replace(/\/$/, '')}/event/${encodeURIComponent(eventId)}`;
}

/**
 * A list of matches, with a button per match that opens it on the website (bets are placed
 * there, never in the chat).
 */
export function matchListMessage(input: {
  title: string;
  events: readonly EventSummary[];
  locale: BotLocale;
  webUrl: string;
  demo: boolean;
}): BotMessage {
  const t = textOf(input.locale);
  const events = input.events.slice(0, MAX_MATCHES_PER_MESSAGE);
  const lines = [
    ...(input.demo ? [t.demo] : []),
    input.title,
    '',
    ...(events.length === 0 ? [t.noMatches] : events.map((e) => matchLine(e, input.locale))),
    '',
    t.footer,
  ];
  const buttons: InlineButton[][] = events.map((event) => [
    {
      text: `${t.open}: ${name(event.home.name, input.locale)} v ${name(event.away.name, input.locale)}`.slice(
        0,
        64,
      ),
      url: eventUrl(input.webUrl, event.id),
    },
  ]);
  return {
    text: lines.join('\n'),
    ...(buttons.length === 0 ? {} : { replyMarkup: { inline_keyboard: buttons } }),
  };
}

/**
 * Telegram's share page for the bot's own link (https://t.me/<bot>): the player picks the chats
 * to send it to (owner, 17 Nov 2026: players can share the bot with their friends).
 */
export function shareUrl(botUsername: string, locale: BotLocale): string {
  const link = `https://t.me/${botUsername}`;
  return `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(
    textOf(locale).shareText,
  )}`;
}

/** The /share answer: the invitation button and the bot's link to copy. */
export function shareMessage(botUsername: string, locale: BotLocale): BotMessage {
  const t = textOf(locale);
  return {
    text: `${t.shareIntro}\nhttps://t.me/${botUsername}`,
    replyMarkup: { inline_keyboard: [[{ text: t.menuShare, url: shareUrl(botUsername, locale) }]] },
  };
}

/**
 * The main menu: today, live, top matches, top leagues; "Forgot PIN" when the reset is on and
 * "Share with friends" once the bot knows its own username.
 */
export function menuMessage(
  locale: BotLocale,
  demo: boolean,
  options: { reset?: boolean; deposit?: boolean; botUsername?: string } = {},
): BotMessage {
  const t = textOf(locale);
  const { reset = false, deposit = false, botUsername } = options;
  return {
    text: [...(demo ? [t.demo] : []), t.welcome, '', t.help, '', t.footer].join('\n'),
    replyMarkup: {
      inline_keyboard: [
        [
          { text: t.menuToday, callback_data: 'm:today' },
          { text: t.menuLive, callback_data: 'm:live' },
        ],
        [
          { text: t.menuTop, callback_data: 'm:top' },
          { text: t.menuLeagues, callback_data: 'm:leagues' },
        ],
        ...(reset ? [[{ text: t.menuReset, callback_data: 'm:reset' }]] : []),
        ...(deposit ? [[{ text: t.menuDeposit, callback_data: 'm:deposit' }]] : []),
        ...(botUsername === undefined
          ? []
          : [[{ text: t.menuShare, url: shareUrl(botUsername, locale) }]]),
      ],
    },
  };
}

/** Callback data is at most 64 bytes: a league whose slug does not fit is left out. */
const CALLBACK_MAX_BYTES = 64;

/** The top leagues as buttons (two per row). */
export function leaguesMessage(
  leagues: readonly { slug: string; name: LocalizedNameValue; flag: string; eventCount: number }[],
  locale: BotLocale,
): BotMessage {
  const t = textOf(locale);
  const fitting = leagues.filter(
    (league) => Buffer.byteLength(`lg:${league.slug}`, 'utf8') <= CALLBACK_MAX_BYTES,
  );
  if (fitting.length === 0) return { text: t.noMatches };
  const rows: InlineButton[][] = [];
  for (let i = 0; i < fitting.length; i += 2) {
    rows.push(
      fitting.slice(i, i + 2).map((league) => ({
        text: `${league.flag} ${name(league.name, locale)} (${league.eventCount})`.slice(0, 64),
        callback_data: `lg:${league.slug}`,
      })),
    );
  }
  return { text: t.chooseLeague, replyMarkup: { inline_keyboard: rows } };
}

/** How long ago, in plain words ("3 min ago"; "never"). */
function ago(at: Date | null, now: Date, locale: BotLocale): string {
  if (at === null) return textOf(locale).statusNever;
  const minutes = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60_000));
  if (minutes < 120) return `${minutes} min`;
  return `${Math.round(minutes / 60)} h`;
}

/** The owner's /status: the SMS rail at a glance. */
export function statusMessage(
  health: { lastGatewaySmsAt: Date | null; reviewQueue: number; manualPayoutsOpen: number },
  now: Date,
  locale: BotLocale,
): string {
  const t = textOf(locale);
  return [
    t.statusTitle,
    `${t.statusLastSms}: ${ago(health.lastGatewaySmsAt, now, locale)}`,
    `${t.statusReview}: ${health.reviewQueue}`,
    `${t.statusPayouts}: ${health.manualPayoutsOpen}`,
  ].join('\n');
}

/** A command from a message text: "/today@NahubetBot extra" → "today". Null for no command. */
export function parseCommand(text: string | undefined): string | null {
  if (text === undefined) return null;
  const match = /^\/([A-Za-z_]{1,32})(?:@\w+)?(?:\s|$)/.exec(text.trim());
  return match === null ? null : match[1]!.toLowerCase();
}

/** Asks for the person's own number, with Telegram's one-tap "share my number" button. */
export function resetAskMessage(locale: BotLocale): BotMessage {
  const t = textOf(locale);
  return {
    text: t.resetAsk,
    replyMarkup: {
      keyboard: [[{ text: t.resetButton, request_contact: true }]],
      resize_keyboard: true,
      one_time_keyboard: true,
    },
  };
}

/** "Deposit problem" (G5.4): asks for the person's own number with the one-tap button. */
export function depositAskMessage(locale: BotLocale): BotMessage {
  const t = textOf(locale);
  return {
    text: t.depositAsk,
    replyMarkup: {
      keyboard: [[{ text: t.resetButton, request_contact: true }]],
      resize_keyboard: true,
      one_time_keyboard: true,
    },
  };
}

const DEPOSIT_METHODS: Readonly<Record<string, 'telebirr' | 'cbe' | 'chapa'>> = {
  telebirr: 'telebirr',
  tele: 'telebirr',
  ቴሌብር: 'telebirr',
  cbe: 'cbe',
  bank: 'cbe',
  ባንክ: 'cbe',
  chapa: 'chapa',
  ቻፓ: 'chapa',
};

/**
 * "500 telebirr CK51X2QZ" → amount (santim), method and reference, in any order after the amount;
 * null without an amount. The method defaults to `other`, the reference to none.
 */
export function parseDepositDetails(text: string | undefined): {
  amount: bigint;
  method: 'telebirr' | 'cbe' | 'chapa' | 'other';
  reference: string | null;
} | null {
  const words = (text ?? '')
    .trim()
    .split(/\s+/)
    .filter((w) => w !== '');
  // Thousands separators (1,250.50) and an ETB or birr label are allowed around the amount.
  const bare = (word: string) => word.replace(/etb|birr|ብር/gi, '').replace(/,/g, '');
  const amountAt = words.findIndex((w) => /^\d{1,7}(?:\.\d{1,2})?$/.test(bare(w)));
  if (amountAt < 0) return null;
  const digits = bare(words[amountAt]!);
  const [whole, cents = ''] = digits.split('.');
  const amount = BigInt(whole!) * 100n + BigInt((cents + '00').slice(0, 2));
  if (amount <= 0n) return null;
  let method: 'telebirr' | 'cbe' | 'chapa' | 'other' = 'other';
  let reference: string | null = null;
  for (const [i, word] of words.entries()) {
    if (i === amountAt) continue;
    const known = DEPOSIT_METHODS[word.toLowerCase()];
    if (known !== undefined) method = known;
    else if (reference === null && /^[A-Za-z0-9._/-]{4,64}$/.test(word)) reference = word;
  }
  return { amount, method, reference };
}

/** The reset code, with a button to the website's reset page. */
export function resetCodeMessage(code: string, locale: BotLocale, webUrl: string): BotMessage {
  const t = textOf(locale);
  return {
    text: t.resetCode.replace('{code}', code),
    replyMarkup: {
      inline_keyboard: [
        [{ text: t.resetOpen, url: `${webUrl.replace(/\/$/, '')}/reset-password` }],
      ],
    },
  };
}

/** "/start reset" (the website's Telegram link): the payload after /start, or null. */
export function startPayload(text: string | undefined): string | null {
  const match = /^\/start(?:@\w+)?\s+(\S+)/.exec(text?.trim() ?? '');
  return match === null ? null : match[1]!;
}

/** The argument after a command ("/ticket k7mx 9p2a" → "k7mx 9p2a"), or null. */
export function commandArgument(text: string | undefined): string | null {
  if (text === undefined) return null;
  const match = /^\/[A-Za-z_]{1,32}(?:@\w+)?\s+(.+)$/s.exec(text.trim());
  return match === null ? null : match[1]!.trim();
}

/** ETB with two decimals, from santim as a decimal string ("12345" → "ETB 123.45"). */
function etb(santim: string): string {
  const n = BigInt(santim);
  return `ETB ${(n / 100n).toLocaleString('en-US')}.${String(n % 100n).padStart(2, '0')}`;
}

/** A shop ticket's public state for the bot (never its payout code). */
export function ticketMessage(status: PublicTicketStatusResponse, locale: BotLocale): BotMessage {
  const t = textOf(locale);
  const amount = status.amount === null ? '' : etb(status.amount);
  const shop = `${status.shop.label} ${status.shop.name}`;
  const line = {
    open: t.ticketOpen,
    lost: t.ticketLost,
    // A lost ticket's cashback is collected like a win, but it did not win.
    payable: (status.cashback === null || status.cashback === undefined
      ? t.ticketPayable
      : t.ticketCashback
    )
      .replace('{amount}', amount)
      .replace('{shop}', shop),
    paid: t.ticketPaid.replace('{amount}', amount),
    expired: t.ticketExpired,
    cancelled: t.ticketCancelled,
  }[status.state];
  return { text: `${t.ticketTitle.replace('{number}', status.number)}\n${line}` };
}
