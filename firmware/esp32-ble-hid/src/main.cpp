// iPhone Desktop - BLE HID bridge firmware for ESP32 / ESP32-S3 / ESP32-C3.
//
// Pairs with the iPhone as a Bluetooth LE keyboard + mouse (+ media keys) and
// executes line-based commands received from the Windows app over USB serial.
//
// Serial protocol (115200 baud, one command per line, '\n' terminated):
//   ?                      -> "IPHB <version> ble=<0|1>"
//   S <step> <intervalMs>  set movement step size (counts/report) and report interval
//   H                      home: slam pointer into the top-left corner
//   M <dx> <dy>            relative move, executed as fixed-size steps (constant speed)
//   B <mask>               mouse buttons (bit0 left, bit1 right, bit2 middle, bit3 back, bit4 forward)
//   W <v> <h>              wheel (vertical, horizontal pan), -127..127
//   K <mod> k1..k6         keyboard report (modifier byte + up to 6 HID usages; all 0 = release)
//   C <usage>              consumer key tap (e.g. 233 vol+, 234 vol-, 205 play/pause)
//   T <text>               type printable ASCII text (US layout)
// Events sent to the host:  "EVT BLE 1" / "EVT BLE 0"

#include <Arduino.h>
#include <NimBLEDevice.h>
#include <NimBLEHIDDevice.h>

static const char *FW_VERSION = "1.0.0";
static const char *DEVICE_NAME = "iPhone Desktop Input";

static const uint8_t REPORT_MAP[] = {
  // Keyboard, report ID 1
  0x05, 0x01, 0x09, 0x06, 0xA1, 0x01, 0x85, 0x01,
  0x05, 0x07, 0x19, 0xE0, 0x29, 0xE7, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x08, 0x81, 0x02,
  0x95, 0x01, 0x75, 0x08, 0x81, 0x01,
  0x95, 0x05, 0x75, 0x01, 0x05, 0x08, 0x19, 0x01, 0x29, 0x05, 0x91, 0x02,
  0x95, 0x01, 0x75, 0x03, 0x91, 0x01,
  0x95, 0x06, 0x75, 0x08, 0x15, 0x00, 0x25, 0x73, 0x05, 0x07, 0x19, 0x00, 0x29, 0x73, 0x81, 0x00,
  0xC0,
  // Mouse, report ID 2: 5 buttons, X, Y, wheel, AC Pan
  0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x85, 0x02, 0x09, 0x01, 0xA1, 0x00,
  0x05, 0x09, 0x19, 0x01, 0x29, 0x05, 0x15, 0x00, 0x25, 0x01, 0x95, 0x05, 0x75, 0x01, 0x81, 0x02,
  0x95, 0x01, 0x75, 0x03, 0x81, 0x03,
  0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x09, 0x38, 0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x03, 0x81, 0x06,
  0x05, 0x0C, 0x0A, 0x38, 0x02, 0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x01, 0x81, 0x06,
  0xC0, 0xC0,
  // Consumer control, report ID 3: one 16-bit usage
  0x05, 0x0C, 0x09, 0x01, 0xA1, 0x01, 0x85, 0x03,
  0x15, 0x00, 0x26, 0xFF, 0x03, 0x19, 0x00, 0x2A, 0xFF, 0x03, 0x75, 0x10, 0x95, 0x01, 0x81, 0x00,
  0xC0
};

static NimBLEServer *server = nullptr;
static NimBLEHIDDevice *hid = nullptr;
static NimBLECharacteristic *kbInput = nullptr;
static NimBLECharacteristic *mouseInput = nullptr;
static NimBLECharacteristic *consumerInput = nullptr;
static volatile bool bleConnected = false;

static int stepCounts = 10;      // counts per report while moving
static int stepIntervalMs = 15;  // ms between movement reports
static uint8_t buttons = 0;

class ServerCallbacks : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer *s, ble_gap_conn_desc *desc) override {
    // Ask for the fastest interval iOS grants HID devices (11.25-15 ms).
    s->updateConnParams(desc->conn_handle, 9, 12, 0, 400);
    bleConnected = true;
    Serial.println("EVT BLE 1");
  }
  void onDisconnect(NimBLEServer *s) override {
    bleConnected = false;
    buttons = 0;
    Serial.println("EVT BLE 0");
    // NimBLEServer restarts advertising on disconnect by default.
  }
};

static void sendMouse(int8_t dx, int8_t dy, int8_t wheel = 0, int8_t pan = 0) {
  if (!bleConnected) return;
  uint8_t r[5] = { buttons, (uint8_t)dx, (uint8_t)dy, (uint8_t)wheel, (uint8_t)pan };
  mouseInput->setValue(r, sizeof(r));
  mouseInput->notify();
}

static void sendKeys(uint8_t mod, const uint8_t keys[6]) {
  if (!bleConnected) return;
  uint8_t r[8] = { mod, 0, keys[0], keys[1], keys[2], keys[3], keys[4], keys[5] };
  kbInput->setValue(r, sizeof(r));
  kbInput->notify();
}

static void sendConsumer(uint16_t usage) {
  if (!bleConnected) return;
  uint8_t r[2] = { (uint8_t)(usage & 0xFF), (uint8_t)(usage >> 8) };
  consumerInput->setValue(r, sizeof(r));
  consumerInput->notify();
}

// Relative move in fixed-size steps so that iOS sees a constant pointer speed
// (its acceleration curve then applies a constant gain the app calibrates).
static void moveSteps(long dx, long dy) {
  while (dx != 0 || dy != 0) {
    int sx = (int)constrain(dx, (long)-stepCounts, (long)stepCounts);
    int sy = (int)constrain(dy, (long)-stepCounts, (long)stepCounts);
    sendMouse((int8_t)sx, (int8_t)sy);
    dx -= sx;
    dy -= sy;
    delay(stepIntervalMs);
  }
}

static void homePointer() {
  // Large fast moves: acceleration is welcome here, iOS clamps at the corner.
  for (int i = 0; i < 25; i++) {
    sendMouse(-127, -127);
    delay(stepIntervalMs);
  }
  delay(30);
}

// US-layout ASCII -> (usage, shift)
static bool asciiToHid(char c, uint8_t &usage, bool &shift) {
  shift = false;
  if (c >= 'a' && c <= 'z') { usage = 0x04 + (c - 'a'); return true; }
  if (c >= 'A' && c <= 'Z') { usage = 0x04 + (c - 'A'); shift = true; return true; }
  if (c >= '1' && c <= '9') { usage = 0x1E + (c - '1'); return true; }
  if (c == '0') { usage = 0x27; return true; }
  static const char *plain = " -=[]\\;'`,./\n\t";
  static const uint8_t plainU[] = { 0x2C, 0x2D, 0x2E, 0x2F, 0x30, 0x31, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x28, 0x2B };
  for (int i = 0; plain[i]; i++) if (plain[i] == c) { usage = plainU[i]; return true; }
  static const char *shifted = "!@#$%^&*()_+{}|:\"~<>?";
  static const uint8_t shiftedU[] = { 0x1E, 0x1F, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x2D, 0x2E, 0x2F, 0x30, 0x31, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38 };
  for (int i = 0; shifted[i]; i++) if (shifted[i] == c) { usage = shiftedU[i]; shift = true; return true; }
  return false;
}

static void typeText(const char *s) {
  static const uint8_t none[6] = { 0 };
  for (; *s; s++) {
    uint8_t u; bool sh;
    if (!asciiToHid(*s, u, sh)) continue;
    uint8_t keys[6] = { u, 0, 0, 0, 0, 0 };
    sendKeys(sh ? 0x02 : 0x00, keys);
    delay(12);
    sendKeys(0, none);
    delay(12);
  }
}

static void handleLine(char *line) {
  char cmd = line[0];
  char *args = line + 1;
  switch (cmd) {
    case '?':
      Serial.printf("IPHB %s ble=%d\n", FW_VERSION, bleConnected ? 1 : 0);
      break;
    case 'S': {
      int s = 0, iv = 0;
      if (sscanf(args, "%d %d", &s, &iv) == 2) {
        stepCounts = constrain(s, 1, 127);
        stepIntervalMs = constrain(iv, 5, 100);
      }
      break;
    }
    case 'H':
      homePointer();
      break;
    case 'M': {
      long dx = 0, dy = 0;
      if (sscanf(args, "%ld %ld", &dx, &dy) == 2) moveSteps(dx, dy);
      break;
    }
    case 'B': {
      int m = 0;
      if (sscanf(args, "%d", &m) == 1) { buttons = (uint8_t)(m & 0x1F); sendMouse(0, 0); delay(stepIntervalMs); }
      break;
    }
    case 'W': {
      int v = 0, h = 0;
      if (sscanf(args, "%d %d", &v, &h) >= 1) sendMouse(0, 0, (int8_t)constrain(v, -127, 127), (int8_t)constrain(h, -127, 127));
      break;
    }
    case 'K': {
      int m = 0, k[6] = { 0 };
      if (sscanf(args, "%d %d %d %d %d %d %d", &m, &k[0], &k[1], &k[2], &k[3], &k[4], &k[5]) >= 1) {
        uint8_t keys[6];
        for (int i = 0; i < 6; i++) keys[i] = (uint8_t)k[i];
        sendKeys((uint8_t)m, keys);
      }
      break;
    }
    case 'C': {
      int u = 0;
      if (sscanf(args, "%d", &u) == 1) { sendConsumer((uint16_t)u); delay(20); sendConsumer(0); }
      break;
    }
    case 'T':
      typeText(args[0] == ' ' ? args + 1 : args);
      break;
    default:
      break;
  }
}

void setup() {
  Serial.setRxBufferSize(4096);
  Serial.begin(115200);

  NimBLEDevice::init(DEVICE_NAME);
  NimBLEDevice::setPower(ESP_PWR_LVL_P9);
  NimBLEDevice::setSecurityAuth(true, false, true);         // bonding, no MITM (Just Works), secure connections
  NimBLEDevice::setSecurityIOCap(BLE_HS_IO_NO_INPUT_OUTPUT);

  server = NimBLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());

  hid = new NimBLEHIDDevice(server);
  kbInput = hid->inputReport(1);
  hid->outputReport(1);                                      // keyboard LEDs
  mouseInput = hid->inputReport(2);
  consumerInput = hid->inputReport(3);

  hid->manufacturer()->setValue("iPhone Desktop");
  hid->pnp(0x02, 0xE502, 0xA111, 0x0210);
  hid->hidInfo(0x00, 0x01);
  hid->reportMap((uint8_t *)REPORT_MAP, sizeof(REPORT_MAP));
  hid->startServices();
  hid->setBatteryLevel(100);

  NimBLEAdvertising *adv = server->getAdvertising();
  adv->setAppearance(0x03C2);                                // HID mouse
  adv->addServiceUUID(hid->hidService()->getUUID());
  adv->setScanResponse(true);
  adv->start();

  Serial.printf("IPHB %s ble=0\n", FW_VERSION);
}

void loop() {
  static char line[512];
  static size_t len = 0;
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      line[len] = 0;
      if (len) handleLine(line);
      len = 0;
    } else if (len < sizeof(line) - 1) {
      line[len++] = c;
    }
  }
  delay(1);
}
