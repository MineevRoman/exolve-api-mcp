// Russian words for enum values that come from proto (value names like CAMPAIGN_STATUS_IS_FINISHED → "is finished").
// Whole phrases first, then word by word; a phrase with any unknown word stays as is rather than half-translated.

const PHRASES: Record<string, string> = {
  "unspecified": "не указано", "unknown": "неизвестно", "none": "нет", "other": "другое", "any": "любой", "default": "по умолчанию",
  "draft": "черновик", "is run": "запущена", "is stop": "остановлена", "is finished": "завершена", "is progress": "выполняется", "is queue": "в очереди",
  "in progress": "выполняется", "in queue": "в очереди", "queued": "в очереди", "queue": "очередь", "running": "выполняется", "paused": "на паузе",
  "stopped": "остановлено", "finished": "завершено", "completed": "завершено", "success": "успешно", "succeed": "успешно", "fail": "ошибка", "failed": "ошибка",
  "error": "ошибка", "canceled": "отменено", "cancelled": "отменено", "deleted": "удалено", "deleted externally": "удалено извне", "blocked": "заблокировано",
  "active": "активно", "inactive": "неактивно", "disabled": "отключено", "terminated": "расторгнуто", "closed": "закрыто", "new": "новый",
  "created": "создано", "updated": "обновлено", "ready": "готово", "ready to use": "готово к использованию", "published": "опубликовано",
  "approved": "согласовано", "on approval": "на согласовании", "pre approval": "на предварительном согласовании", "rejected": "отклонено",
  "rejected with comment": "отклонено с комментарием", "pre rejected": "предварительно отклонено", "customer rejected": "отклонено клиентом",
  "rejected by client": "отклонено клиентом", "verified": "проверено", "verification": "проверка", "error verification": "ошибка проверки",
  "uploading": "загружается", "uploaded": "загружено", "sending": "отправляется", "sent": "отправлено", "not sent": "не отправлено",
  "delivered": "доставлено", "transmitted": "передано", "underfunded": "недостаточно средств", "retries exceeded": "попытки исчерпаны",
  "exhausted attempts": "попытки исчерпаны", "partial success": "частично успешно", "success with errors": "успешно с ошибками",
  "skipped": "пропущено", "skipped unchanged": "пропущено без изменений", "no answered": "нет ответа", "busy": "занято", "unavailable": "недоступно",
  "incoming": "входящий", "outgoing": "исходящий", "inbound": "входящий", "outbound": "исходящий",
  "sms": "SMS", "voice": "голосовая", "voice message": "голосовое сообщение", "cascade": "каскадная", "robot": "робот",
  "telegram": "Telegram", "telegram verify": "код в Telegram", "vkontakte": "ВКонтакте", "sms with hlr": "SMS с проверкой HLR",
  "http": "HTTP", "https": "HTTPS", "call list": "список контактов", "callback": "обратный звонок", "redirect": "переадресация",
  "sip redirect": "переадресация на SIP", "static redirect": "переадресация на статический IP", "static": "статический IP",
  "billed": "списано", "prebilled": "предварительно списано", "refunding": "возвращается", "refunded": "возвращено", "authorized": "авторизовано",
  "offline waiting": "ожидает (офлайн)", "offline billing": "списание (офлайн)", "online": "онлайн", "offline": "офлайн",
  "regular": "обычный", "bronze": "бронзовый", "silver": "серебряный", "gold": "золотой", "platinum": "платиновый", "exclusive": "эксклюзивный",
  "def": "мобильный", "abc": "городской", "kdu": "8-800", "cen": "центральный", "uan": "единый номер",
  "mts": "МТС", "megafon": "МегаФон", "beeline": "Билайн", "tele2": "Т2", "smarts": "Смартс", "rostelecom": "Ростелеком", "sbermobile": "СберМобайл",
  "authorization": "авторизационный", "service": "сервисный", "transaction": "транзакционный", "promo": "рекламный",
  "neutral": "нейтральная", "good": "доброжелательная", "evil": "злая", "friendly": "дружелюбная", "strict": "строгая", "whisper": "шёпот",
  "modern": "современная", "classic": "классическая", "sad": "грустная", "surprised": "удивлённая", "conversational": "разговорная",
  "physical": "физическое лицо", "entrepreneur": "ИП", "juridical": "юрлицо", "signed": "подписано", "not signed": "не подписано",
  "credit": "кредит", "advance": "аванс", "credit limit": "кредитный лимит", "manual": "вручную", "scheduled": "по расписанию",
  "sequential": "последовательно", "parallel": "параллельно", "random": "случайно", "consistent": "по порядку",
  "activity score": "оценка активности", "best call time": "лучшее время звонка", "base number info": "информация о номере",
  "detail": "детальный", "analytics": "аналитический", "full": "полный", "partial": "частичный",
  "receiver": "приём", "transmitter": "передача", "transceiver": "приём и передача",
};

const WORDS: Record<string, string> = {
  rejected: "отклонено:", alpha: "альфа", name: "имя", template: "шаблон", on: "на", approval: "согласовании", active: "активно",
  number: "номер", source: "отправитель", destination: "получатель", not: "не", found: "найден", lookup: "поиск", failed: "не удался",
  incorrect: "неверный", forbidden: "запрещённый", operator: "оператор", max: "максимум", segments: "сегментов", wrong: "неверное",
  vendor: "поставщик", text: "текст", does: "", match: "совпадает", with: "с", belong: "принадлежит", to: "", client: "клиенту",
  permitted: "разрешён", preprocess: "предобработка", activity: "активности", score: "оценка", result: "результат", below: "ниже",
  threshold: "порога", for: "для", hlr: "HLR", def: "мобильный", account: "аккаунт", verified: "подтверждён", already: "уже",
  exist: "существует", agreement: "договор", customer: "клиент", fraudster: "мошенник", terrorist: "в перечне", passport: "паспорт",
  lost: "утерян", sign: "подпись", phone: "телефон", missing: "не указан", org: "организация", liquidate: "ликвидирована",
  status: "статус", interval: "интервал", sec: "с", min: "мин", plus: "и более", month: "месяц", months: "месяцев",
};

/** Proto value label in Russian, or the label unchanged when it cannot be translated entirely. */
export function toRussian(label: string): string {
  if (!/^[a-z0-9 ]+$/.test(label)) return label;
  const l = label.replace(/^(number type|number category|type) /, "");
  if (PHRASES[l]) return PHRASES[l];
  const words = l.split(" ");
  if (!words.every((w) => w in WORDS || /^\d+$/.test(w))) return label;
  return words.map((w) => WORDS[w] ?? w).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}
