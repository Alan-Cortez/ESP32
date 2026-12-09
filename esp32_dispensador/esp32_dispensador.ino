#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>

// ============================================================
// CONFIGURACIÓN DE RED WIFI Y SERVIDOR WEB
// ============================================================
const char* ssid = "EIINRT766-14";
const char* password = "Eiinrt365C";

// Reemplaza por tu URL de Vercel (ejemplo: "https://tu-proyecto.vercel.app/api/dispense")
// o por tu IP local si pruebas en casa (ejemplo: "http://192.168.1.50:3000/api/dispense")
const char* serverUrl = "https://TU-PROYECTO.vercel.app/api/dispense";
const char* deviceId = "dispensador-escuela-1";

// ============================================================
// PINES DEL PROTOTIPO (ESP32)
// Nota de seguridad del diseño:
// - Usar divisor de voltaje en ECHO_PIN (5V -> 3.3V) para proteger la ESP32.
// - Conectar la bomba mediante transistor/MOSFET o módulo relevador,
//   NUNCA directamente al pin de la ESP32.
// ============================================================
#define TRIG_PIN 5
#define ECHO_PIN 18
#define BOMBA_PIN 19
#define LED_ESTADO_PIN 2     // LED integrado / indicador de funcionamiento
#define LED_GEL_BAJO_PIN 4   // LED indicador de gel bajo (con resistencia)

// ============================================================
// PARÁMETROS DE DETECCIÓN Y DOSIFICACIÓN (Según Etapa 3)
// ============================================================
const float DISTANCIA_MIN_CM = 5.0;
const float DISTANCIA_MAX_CM = 8.0;
const float DOSIS_ML = 2.0;

// Ajusta este tiempo con una jeringa graduada para entregar ~2 ml
const unsigned long TIEMPO_BOMBA_MS = 1500;

// Tiempo mínimo de espera entre activaciones (anti-rebote)
const unsigned long COOLDOWN_MS = 3000;

unsigned long ultimaActivacion = 0;

float medirDistancia() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(3);

  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);

  digitalWrite(TRIG_PIN, LOW);

  long duracion = pulseIn(ECHO_PIN, HIGH, 30000);
  if (duracion == 0) return -1;

  return duracion * 0.0343 / 2.0;
}

void activarBomba() {
  digitalWrite(BOMBA_PIN, HIGH);
  delay(TIEMPO_BOMBA_MS);
  digitalWrite(BOMBA_PIN, LOW);
}

void registrarEnBaseDeDatos(float distancia) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("WiFi desconectado, no se pudo registrar.");
    return;
  }

  HTTPClient http;
  WiFiClientSecure secureClient;
  bool iniciado = false;

  if (String(serverUrl).startsWith("https://")) {
    secureClient.setInsecure();
    iniciado = http.begin(secureClient, serverUrl);
  } else {
    iniciado = http.begin(serverUrl);
  }

  if (iniciado) {
    http.addHeader("Content-Type", "application/json");

    String payload =
      "{\"distancia\":" + String(distancia, 2) +
      ",\"ml\":" + String(DOSIS_ML, 1) +
      ",\"deviceId\":\"" + String(deviceId) + "\"}";

    int httpCode = http.POST(payload);
    Serial.print("Servidor HTTP: ");
    Serial.println(httpCode);

    if (httpCode > 0) {
      String respuesta = http.getString();
      Serial.println("Respuesta: " + respuesta);

      // Si el servidor indica que el gel está por acabarse, encendemos el LED de alerta
      bool gelBajo = respuesta.indexOf("\"lowGel\":true") >= 0;
      digitalWrite(LED_GEL_BAJO_PIN, gelBajo ? HIGH : LOW);
      if (gelBajo) {
        Serial.println("ALERTA: El gel esta por acabarse. Recargar deposito.");
      }
    }

    http.end();
  } else {
    Serial.println("No se pudo conectar con el servidor web.");
  }
}

void setup() {
  Serial.begin(115200);

  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  pinMode(BOMBA_PIN, OUTPUT);
  pinMode(LED_ESTADO_PIN, OUTPUT);
  pinMode(LED_GEL_BAJO_PIN, OUTPUT);

  digitalWrite(BOMBA_PIN, LOW);
  digitalWrite(LED_ESTADO_PIN, LOW);
  digitalWrite(LED_GEL_BAJO_PIN, LOW);

  WiFi.begin(ssid, password);
  Serial.print("Conectando WiFi");

  while (WiFi.status() != WL_CONNECTED) {
    digitalWrite(LED_ESTADO_PIN, !digitalRead(LED_ESTADO_PIN));
    delay(400);
    Serial.print(".");
  }

  digitalWrite(LED_ESTADO_PIN, HIGH);
  Serial.println("\nWiFi conectado!");
  Serial.print("IP de la ESP32: ");
  Serial.println(WiFi.localIP());
}

void loop() {
  float distancia = medirDistancia();
  unsigned long ahora = millis();

  if (distancia >= DISTANCIA_MIN_CM && distancia <= DISTANCIA_MAX_CM) {
    if (ahora - ultimaActivacion >= COOLDOWN_MS) {
      Serial.print("Mano detectada a ");
      Serial.print(distancia, 2);
      Serial.println(" cm -> Dispensando gel...");

      digitalWrite(LED_ESTADO_PIN, LOW);
      activarBomba();
      digitalWrite(LED_ESTADO_PIN, HIGH);

      registrarEnBaseDeDatos(distancia);
      ultimaActivacion = millis();

      // Esperar a que la persona retire la mano antes de permitir otro disparo
      while (true) {
        float d = medirDistancia();
        if (d < 0 || d > DISTANCIA_MAX_CM + 2.0) {
          break;
        }
        delay(150);
      }
    }
  }

  delay(120);
}
