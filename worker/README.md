# Монтажна работилница: worker

Python 3.11 услуга, която взема заявки от таблица `edit_jobs`, сваля суровите клипове от Google Drive, ги транскрибира с faster-whisper (`large-v3-turbo`, int8, CPU) и за всеки ред от сценария намира най-добрия дубъл. Работи в GitHub Actions (`.github/workflows/montage.yml`, на всеки 15 минути или ръчно). Към Drive само чете, нищо не се записва обратно.

Репото е публично, затова логовете съдържат само броя клипове, времена и id на заявката. Никога текст от транскрипта, имена на файлове или сценарий.

## Google service account (еднократно)

1. Отвори [Google Cloud Console](https://console.cloud.google.com/) и направи нов проект (например `snimai-montage`).
2. APIs & Services > Library > потърси **Google Drive API** > Enable.
3. IAM & Admin > Service accounts > Create service account. Име например `montage-worker`. Роли не са нужни.
4. Отвори новия service account > таб Keys > Add key > Create new key > **JSON** > Create. Свали се файл.
5. Копирай имейла на service account-а (завършва на `...iam.gserviceaccount.com`).
6. В Google Drive натисни Share на папката със суровите клипове, добави този имейл като **Viewer**.
7. В GitHub: Settings > Secrets and variables > Actions > New repository secret. Име `GOOGLE_SERVICE_ACCOUNT_JSON`, стойност: целият текст от JSON файла. Нужни са и `SUPABASE_URL` и `SUPABASE_SERVICE_ROLE_KEY`.
8. Изтрий свалния JSON файл от компютъра си.

Поддържани файлове: mp4, mov, m4v, mxf, mts, avi, wav, m4a, mp3. Чете се само директно съдържание на папката (без подпапки).

## Локално пускане

Нужни са Python 3.11 и ffmpeg.

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r worker/requirements.txt
python -m pytest -q worker            # тестове, без мрежа и без модел

export SUPABASE_URL=...
export SUPABASE_SERVICE_ROLE_KEY=...
export GOOGLE_SERVICE_ACCOUNT_JSON="$(cat key.json)"
export WHISPER_MODEL=base             # по желание, по-малък модел за проба
python -m worker.main
```

Първото пускане сваля модела (около 1,5 GB за `large-v3-turbo`) в `~/.cache/huggingface`. В Actions той се кешира. Едно пускане взема най-много 3 заявки.

## Как работи

Първо се проверява дали има заявка със статус `queued`. Ако няма, нищо повече не се инсталира. Заявката се взима атомарно (`status = queued` става `processing`), клиповете се обработват един по един, а временните файлове се трият веднага. При грешка статусът става `error` с четливо съобщение. Повторно пусната заявка първо изтрива старите клипове, сегменти и дублове.
