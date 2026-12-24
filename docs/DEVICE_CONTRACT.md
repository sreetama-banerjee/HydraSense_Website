# Device Contract - ESP32 -> Database

Ye file hardware phase ke liye hai. ESP32 ko database ke saath kaise baat karni hai, yahan likha hai.

## 1. Kya bhejna hai (JSON)

Har button-press measurement = **ek JSON record**.

```json
{
  "device": "HS-001",
  "ts": 1767225600,
  "lat": 22.57260,
  "lon": 88.36390,
  "ph": 7.42,
  "tds": 318,
  "temp": 27.6,
  "turb": 3.1,
  "flags": 0,
  "stable": true,
  "calDays": 12,
  "sats": 8,
  "batt": 3.91
}
```

| Field | Type | Zaroori | Matlab | Allowed range |
|---|---|---|---|---|
| `device` | string | haan | Device ID (admin ne jo diya) | 1-32 chars |
| `ts` | number | haan | Unix time **seconds** mein (UTC) | > 1700000000, future mein 10 min se zyada nahi |
| `lat`, `lon` | number | haan | GPS location | -90..90, -180..180 |
| `ph` | number | nahi (optional) | pH (calibrated). Agar unit mein pH sensor nahi hai to ye field mat bhejo; owner website par pH meter ki value baad mein daalega (`phMan`) | 0..14 |
| `tds` | number | haan | ppm (temperature-compensated) | 0..5000 |
| `temp` | number | haan | Water temperature °C | -5..70 |
| `turb` | number | haan | NTU | 0..4000 |
| `flags` | number | nahi | Error bits (neeche) | 0..255 |
| `stable` | bool | nahi | 60 s ke baad readings settle hui? | true/false |
| `calDays` | number | nahi | Last calibration ko kitne din hue | 0..3650 |
| `sats` | number | nahi | GPS satellites | 0..60 |
| `batt` | number | nahi | Battery volts | 0..6 |
| `note` | string | nahi | Chhota text | max 80 chars |

Iske alawa koi aur field bhejoge to database reject kar dega. `test` aur `tan` fields device nahi bhejta (`test` sirf admin bhej sakta hai).

### `flags` bits (ESP32 set karega)

| Bit | Value | Matlab |
|---|---|---|
| 0 | 1 | pH probe unstable / disconnected |
| 1 | 2 | TDS probe unstable / disconnected |
| 2 | 4 | Turbidity probe unstable / disconnected |
| 3 | 8 | Temperature sensor (DS18B20) missing |
| 4 | 16 | GPS fix weak / purani location |

Jitne zyada flags, website par utna kam **Confidence score**.

### Kya ESP32 ka kaam hai, kya website ka

- **ESP32:** raw ADC -> pH/ppm/NTU, calibration, temperature compensation, median of samples, stability check, flags, LED.
- **Website:** WQI, Class A-E, oxygen/ammonia/salinity/hardness estimate, fish, alerts, confidence. Isliye ESP32 ko ye sab calculate karke **nahi** bhejna hai.

## 2. Authentication flow (REST)

Har device ka apna email + password hai (Admin -> Add device se milta hai).

### Step A - Login (idToken lo)

```
POST https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=<API_KEY>
Content-Type: application/json

{"email":"<DEVICE_EMAIL>","password":"<DEVICE_PASS>","returnSecureToken":true}
```
Response mein `idToken` (1 ghante valid), `refreshToken`, `localId` aata hai.

### Step B - Measurement likho

```
POST https://<DB_URL>/hydrasense_v2/measurements.json?auth=<idToken>
Content-Type: application/json

{ ...upar wala JSON... }
```
Success par `{"name":"-Nxxxxxxxx"}` aata hai. Wo naye record ka ID hai.

Error aaye to:
- `401 Permission denied` -> idToken expire hua, ya device registered nahi, ya `device` field galat ID hai.
- `400` / "Permission denied" -> koi field range ke bahar hai ya extra field hai.

> Sirf **naya record banana** allowed hai. Device purana record badal ya delete nahi kar sakta.

### ESP32 par HTTPS

`WiFiClientSecure` use hoga. Shuru mein `client.setInsecure()` se test kar sakte hain, final product mein Google ka root certificate set karenge. Ye hardware phase mein dekhenge.

### Time (`ts`)

ESP32 ko sahi time chahiye. Teen tareeke:
1. **GPS time** (NEO-6M deta hai) - field mein best, kyunki GPS fix to chahiye hi.
2. NTP (Wi-Fi par `configTime`).
3. Dono na mile to measurement save mat karo; LED par error dikhao.

## 3. Test with curl (laptop se, ESP32 ke bina)

```
# 1. login
curl -s -X POST "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"email":"DEVICE_EMAIL","password":"DEVICE_PASS","returnSecureToken":true}'

# 2. idToken copy karke
curl -s -X POST "https://virtualtpms-default-rtdb.asia-southeast1.firebasedatabase.app/hydrasense_v2/measurements.json?auth=ID_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"device":"HS-001","ts":1767225600,"lat":22.5726,"lon":88.3639,"ph":7.4,"tds":300,"temp":27.5,"turb":3}'
```
(`ts` ko current Unix time se badal dena, warna "future" ya purana dikhega. `https://www.unixtimestamp.com` se mil jayega.)

## 4. Spot (50 m) kaise banta hai

Device ko spot ke baare mein kuch nahi bhejna. Website har measurement ki GPS location dekhkar 50 m ke andar wale records ko ek spot mein jod deti hai. Isi se history, "pichli baar se kitna badla" aur pollution alert banta hai.


---

## Version 2 additions (optional fields)

Old devices keep working: none of these fields is required.

| Field | Type | Meaning |
|---|---|---|
| `ec` | number, 0-20000 | Conductivity in µS/cm, compensated to 25 °C. If present, the website computes TDS = factor × EC (factor set on the admin page, default 0.5). Still send `tds` as well. |
| `orp` | number, -2000..2000 | ORP in mV (Pro). Shown only; not used in any score. |
| `do` | number, 0-30 | Dissolved oxygen in mg/L (Pro, real sensor only). Never send a calculated value. |
| `mode` | `"static"` or `"dynamic"` | `dynamic` = taken from the boat. |
| `flags` bit 32 | | EC/TDS reading is at or above the probe range. The website then shows "> value, approximate". |

`kit` (ammonia, nitrate, chlorine, hardness, iron, H2S vial) can be written only by the admin, from the admin page.

The device version (Lite / Commercial / Pro) and "has boat base" are set per device on the admin page, not sent by the device.
A Lite device is assumed to have a TDS probe that is reliable only up to about 1000 mg/L.

Boat control uses separate nodes: see BOAT_CONTRACT.md.

---

## Analyse and Log (read this first: it changes where the device writes)

A button-press measurement is **no longer saved to the history by the device**. The device writes it to a "live" slot, the website **analyses** it, and only when the owner presses **Log** is it copied into the history.

| | Old | New |
|---|---|---|
| Device writes to | `POST .../hydrasense_v2/measurements.json` (new record each time) | `PUT .../hydrasense_v2/live/<DEVICE_ID>.json?auth=<idToken>` (same slot overwritten each time) |
| Record | same JSON as section 1 | **same JSON, nothing changes** (`device` must equal `<DEVICE_ID>`) |
| Saved in history | immediately | only when the owner/admin presses **Log** on the Analyse tab |

Everything else (login with the device email and password, the fields, flags, `mode`) stays as written above.

```
PUT https://hydrasense1-default-rtdb.asia-southeast1.firebasedatabase.app/hydrasense_v2/live/HS-001.json?auth=<idToken>
Content-Type: application/json

{ "device":"HS-001", "ts":1767225600, "lat":22.5726, "lon":88.3639, "tds":318, "temp":27.6, "turb":3.1, "flags":0 }
```

Notes
- Use `PUT` (not `POST`): it replaces the live slot, so there is always exactly one live reading per device.
- Success returns the JSON you sent. `401 Permission denied` = idToken expired, device not registered, or `device` does not match the slot name.
- The old path (`POST .../measurements.json`) still works for the device, so old firmware is not broken, but it saves to the history straight away and skips Analyse/Log.
- Website: **Analyse** tab shows the live reading with the full result (nothing saved). **Log this reading** (owner of that module, or the admin) saves it. If the unit has no pH sensor, type the pH-meter value on the Analyse tab first; it is saved with the reading when you press Log.
- Static / Dynamic is unchanged. If the device does not send `mode`, the website saves the mode that is selected at the top of the page when Log is pressed.

### ThingSpeak backup (optional)

If `firmware/thingspeak_key.h` exists (it defines `THINGSPEAK_WRITE_KEY`), the firmware also sends each reading to the public ThingSpeak channel 3628685 after the Firebase upload succeeds, at most once every 16 s. Fields: 1 pH, 2 TDS, 3 Temperature, 4 Turbidity, 5 EC, 6 Latitude, 7 Longitude. It is a read-only demo fallback; Firebase stays the primary store. Never put the key file on GitHub.
