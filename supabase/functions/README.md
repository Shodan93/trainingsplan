# Supabase Edge Functions

Deployt im Projekt `tkxaainjwzvmmdgzsmhh`. Secrets (Anthropic-API-Key, MCP-Key)
liegen in der Tabelle `app_secrets` (RLS ohne Policies → nur Service-Role,
kein Client-Zugriff). **Keine Keys in diesem Repo.**

| Function | Auth | Zweck |
|---|---|---|
| `ai-calories` | Supabase-JWT | Claude schätzt Kalorien aus Freitext oder einem Foto der Mahlzeit, stellt bei unklaren Mengen bis zu 2 Rückfragen. `{ping:true}` meldet, ob die deployte Version Fotos kann – die App zeigt die Foto-Option nur dann. |
| `cardio-ocr` | Supabase-JWT | Liest Werte vom Display eines Cardio-Geräts (Foto → strukturierte Werte) |
| `food-search` | Supabase-JWT | Lebensmittel-Textsuche (Open Food Facts, serverseitig wegen CORS/Rate-Limits) |
| `mcp` | `?key=<mcp_key>` | MCP-Server: App-Steuerung aus dem Claude-Chat (Plan, Kalorien, Mahlzeiten, Gewicht) |

## MCP-Connector einrichten (claude.ai)

1. claude.ai → Einstellungen → **Connectors** → **Custom Connector hinzufügen**
2. URL: `https://tkxaainjwzvmmdgzsmhh.supabase.co/functions/v1/mcp?key=<MCP_KEY>`
   (Key steht in `app_secrets` unter `mcp_key`)
3. Keine OAuth-Konfiguration nötig.

Tools (v2 – Vollzugriff), jedes nimmt `user: "david" | "svenja"`:

- **Überblick/Plan:** get_overview, get_plan, update_exercise (auch Übungstausch
  via `new_name`), add_exercise, remove_exercise, move_exercise,
  add_plan_day, update_plan_day, remove_plan_day
- **Krafttraining:** list_workouts, get_workout (Sätze mit Kurz-IDs),
  update_workout, delete_workout, update_set, delete_sets, exercise_history,
  get_stats, set_weekly_target
- **Ausdauer:** list_cardio, log_cardio, update_cardio, delete_cardio
- **Kalorien:** log_calories, log_ingredients, get_calories, list_calorie_logs
  (Kurz-IDs), update_calorie_log, delete_calorie_logs, get_calorie_settings,
  set_calorie_target
- **Mahlzeiten:** save_meal, list_meals, log_saved_meal (anteilig via
  `portion`), update_meal, delete_meal
- **Gewicht/Maße:** log_weight, get_weight, update_weight, delete_weight,
  log_measurement, list_measurements, delete_measurement
- **Sonstiges:** list_diary (Bewertung/Notiz der Trainings), list_goals,
  set_goal, delete_goal, get_settings, update_settings

Key rotieren: neuen Wert in `app_secrets.name='mcp_key'` schreiben und die
Connector-URL bei beiden Nutzern aktualisieren.

## Deploy

Nach Änderungen an `ai-calories` oder `mcp` müssen die Functions neu deployt
werden (`mcp` mit `verify_jwt=false`). Der App-Code ist abwärtskompatibel:
ohne neues `ai-calories` bleibt die Foto-Option einfach ausgeblendet.
