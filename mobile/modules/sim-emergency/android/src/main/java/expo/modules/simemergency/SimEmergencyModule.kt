package expo.modules.simemergency

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.telephony.SmsManager
import androidx.core.content.ContextCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SimEmergencyModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("SimEmergency")

    Function("isNativeAvailable") {
      true
    }

    AsyncFunction("sendSilentSmsBatch") { recipients: List<String>, message: String ->
      val smsPerm = ContextCompat.checkSelfPermission(context, Manifest.permission.SEND_SMS)
      if (smsPerm != PackageManager.PERMISSION_GRANTED) {
        throw SecurityException("SEND_SMS permission not granted")
      }

      val smsManager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        context.getSystemService(SmsManager::class.java)
      } else {
        @Suppress("DEPRECATION")
        SmsManager.getDefault()
      } ?: throw IllegalStateException("SmsManager unavailable on this device")

      val parts = smsManager.divideMessage(message)
      val results = mutableListOf<Map<String, String>>()

      for (rawPhone in recipients) {
        val cleanPhone = rawPhone.replace(Regex("[^\\d+]"), "")
        if (cleanPhone.isEmpty()) continue
        try {
          smsManager.sendMultipartTextMessage(cleanPhone, null, parts, null, null)
          results.add(
            mapOf(
              "phone" to cleanPhone,
              "status" to "SENT",
              "detail" to "Silent SIM SMS sent directly"
            )
          )
        } catch (e: Exception) {
          results.add(
            mapOf(
              "phone" to cleanPhone,
              "status" to "FAILED",
              "detail" to (e.message ?: "SIM SMS failed")
            )
          )
        }
      }
      results
    }

    AsyncFunction("placeDirectCall") { rawPhone: String ->
      val callPerm = ContextCompat.checkSelfPermission(context, Manifest.permission.CALL_PHONE)
      if (callPerm != PackageManager.PERMISSION_GRANTED) {
        throw SecurityException("CALL_PHONE permission not granted")
      }

      val cleanPhone = rawPhone.replace(Regex("[^\\d+]"), "")
      if (cleanPhone.isEmpty()) {
        throw IllegalArgumentException("Empty phone number")
      }

      val intent = Intent(Intent.ACTION_CALL).apply {
        data = Uri.parse("tel:$cleanPhone")
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
      mapOf("phone" to cleanPhone, "status" to "DIALING")
    }
  }
}
