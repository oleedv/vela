package app.ether.vela.player

import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.Window
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.roundToInt

/** Read gamepad events ahead of focused TV buttons, leaving ordinary remote events with RN. */
internal class GamePadInput(private val window: Window, private val input: (JSONObject) -> Unit) : AutoCloseable {
  private val previous = window.callback
  private val values = IntArray(24)

  private val callback = object : Window.Callback by previous {
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
      val device = event.device
      if (device == null || (!device.supportsSource(InputDevice.SOURCE_GAMEPAD) && !device.supportsSource(InputDevice.SOURCE_JOYSTICK))) {
        return previous.dispatchKeyEvent(event)
      }
      if (event.keyCode == KeyEvent.KEYCODE_BUTTON_MODE) {
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) input(JSONObject().put("type", "menu"))
        return true
      }
      val button = buttons[event.keyCode] ?: return previous.dispatchKeyEvent(event)
      when (event.action) {
        KeyEvent.ACTION_DOWN -> set(button, 1)
        KeyEvent.ACTION_UP -> set(button, 0)
      }
      return true
    }

    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
      if (!event.isFromSource(InputDevice.SOURCE_JOYSTICK) || event.action != MotionEvent.ACTION_MOVE) {
        return previous.dispatchGenericMotionEvent(event)
      }
      analog(16, event.getAxisValue(MotionEvent.AXIS_X))
      analog(18, event.getAxisValue(MotionEvent.AXIS_Y))
      analog(20, event.getAxisValue(MotionEvent.AXIS_Z))
      analog(22, event.getAxisValue(MotionEvent.AXIS_RZ))
      return true
    }
  }

  init { window.callback = callback }

  private fun analog(index: Int, amount: Float) {
    val value = if (abs(amount) >= 0.18f) (amount.coerceIn(-1f, 1f) * 32767).roundToInt() else 0
    set(index, value.coerceAtLeast(0))
    set(index + 1, (-value).coerceAtLeast(0))
  }

  private fun set(index: Int, value: Int) {
    if (values[index] == value) return
    values[index] = value
    input(JSONObject().put("type", "retropad").put("slot", 1).put("index", index).put("value", value))
  }

  override fun close() {
    if (window.callback === callback) window.callback = previous
    for (index in values.indices) set(index, 0)
  }

  companion object {
    private val buttons = mapOf(
      KeyEvent.KEYCODE_BUTTON_A to 0, KeyEvent.KEYCODE_BUTTON_X to 1,
      KeyEvent.KEYCODE_BUTTON_SELECT to 2, KeyEvent.KEYCODE_BUTTON_START to 3,
      KeyEvent.KEYCODE_DPAD_UP to 4, KeyEvent.KEYCODE_DPAD_DOWN to 5,
      KeyEvent.KEYCODE_DPAD_LEFT to 6, KeyEvent.KEYCODE_DPAD_RIGHT to 7,
      KeyEvent.KEYCODE_BUTTON_B to 8, KeyEvent.KEYCODE_BUTTON_Y to 9,
      KeyEvent.KEYCODE_BUTTON_L1 to 10, KeyEvent.KEYCODE_BUTTON_R1 to 11,
      KeyEvent.KEYCODE_BUTTON_L2 to 12, KeyEvent.KEYCODE_BUTTON_R2 to 13,
      KeyEvent.KEYCODE_BUTTON_THUMBL to 14, KeyEvent.KEYCODE_BUTTON_THUMBR to 15,
    )
  }
}
