package sh.paseo.trace

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TraceBoundaryTest {
  @Test fun stallOpenedBeforeBackgroundIsClosedByLifecycleReset() {
    val events = mutableListOf<Pair<String, Map<String, String>>>()
    val watchdog = HeartbeatWatchdog(0) { name, fields -> events += name to fields }

    watchdog.check(HeartbeatTiming.gapMs + 1)
    watchdog.active(false, 800)
    watchdog.active(true, 900)
    watchdog.check(HeartbeatTiming.gapMs + 900)

    assertEquals(
      listOf(
        "js.stall.started" to mapOf(
          "heartbeatGapMs" to "751",
          "lastHeartbeatMonoMs" to "0",
        ),
        "app.lifecycle" to mapOf("state" to "background", "stallOpen" to "true"),
        "app.lifecycle" to mapOf("state" to "foreground", "stallOpen" to "false"),
      ),
      events,
    )
  }

  @Test fun redundantActiveStateDoesNotCreateEventsOrResetHeartbeat() {
    val events = mutableListOf<String>()
    val watchdog = HeartbeatWatchdog(0) { name, _ -> events += name }

    watchdog.active(true, 100)
    watchdog.active(false, 200)
    watchdog.active(false, 300)
    watchdog.active(true, 400)
    watchdog.active(true, 500)
    watchdog.check(1151)

    assertEquals(listOf("app.lifecycle", "app.lifecycle", "js.stall.started"), events)
  }

  @Test fun heartbeatRecoveryResetsOverdueBeforeASecondGap() {
    val events = mutableListOf<String>()
    val watchdog = HeartbeatWatchdog(0) { name, _ -> events += name }

    watchdog.check(HeartbeatTiming.gapMs + 1)
    watchdog.heartbeat(HeartbeatTiming.gapMs + 1)
    watchdog.check(HeartbeatTiming.gapMs + (HeartbeatTiming.gapMs + 1))
    watchdog.check(HeartbeatTiming.gapMs + (HeartbeatTiming.gapMs + 2))

    assertEquals(
      listOf("js.stall.started", "js.stall.recovered", "js.stall.started"),
      events,
    )
  }

  @Test fun closeFailureDuringRotationStopsBeforeCreatingTheNextPart() {
    val storage = MemoryStorage(closeFails = true)
    val failures = mutableListOf<Exception>()
    val log = RotatingLog(storage, { byteArrayOf() }, { failures += it }, maxBytes = 1)

    log.write(byteArrayOf(1))
    log.write(byteArrayOf(2))
    log.write(byteArrayOf(3))

    assertTrue(log.failed)
    assertEquals(1, failures.size)
    assertEquals("close failed", failures.single().message)
    assertEquals(listOf("part-0"), storage.files.keys.toList())
    val appendCallsAfterFailure = storage.appendCalls
    log.finishBatch()
    log.write(byteArrayOf(4))
    assertEquals(appendCallsAfterFailure, storage.appendCalls)
  }

  @Test fun successfulBatchCloseReopensTheCurrentPartBeforeTheNextRotation() {
    val storage = MemoryStorage()
    val log = RotatingLog(storage, { "H".toByteArray() }, { throw it }, maxBytes = 4)

    log.write("ab".toByteArray())
    log.finishBatch()
    log.write("c".toByteArray())
    log.finishBatch()
    log.write("d".toByteArray())

    assertFalse(log.failed)
    assertEquals(listOf("part-0", "part-1"), storage.files.keys.toList())
    assertEquals("Habc", storage.files.getValue("part-0").toString(Charsets.UTF_8))
    assertEquals("Hd", storage.files.getValue("part-1").toString(Charsets.UTF_8))
  }

  @Test fun headerFailureBecomesTerminalAndDoesNotRetryOnLaterWrites() {
    val storage = MemoryStorage()
    val failures = mutableListOf<Exception>()
    val log = RotatingLog(
      storage,
      { throw IOException("header failed") },
      { failures += it },
    )

    log.write(byteArrayOf(1))
    log.finishBatch()
    log.write(byteArrayOf(2))

    assertTrue(log.failed)
    assertEquals(1, failures.size)
    assertEquals("header failed", failures.single().message)
    assertEquals(1, storage.appendCalls)
    assertEquals(listOf("part-0"), storage.files.keys.toList())
  }

  @Test fun retentionStorageFailureIsReportedAfterTheHeaderIsWritten() {
    val storage = MemoryStorage(newestFails = true)
    val failures = mutableListOf<Exception>()
    val log = RotatingLog(storage, { "header".toByteArray() }, { failures += it })

    log.write("payload".toByteArray())
    log.write("retry".toByteArray())

    assertTrue(log.failed)
    assertEquals(1, failures.size)
    assertEquals("listing failed", failures.single().message)
    assertEquals(1, storage.appendCalls)
    assertEquals("header", storage.files.getValue("part-0").toString(Charsets.UTF_8))
  }

  private class MemoryStorage(
    private val closeFails: Boolean = false,
    private val newestFails: Boolean = false,
  ) : LogStorage {
    val files = linkedMapOf<String, ByteArrayOutputStream>()
    var appendCalls = 0
      private set
    var closeCalls = 0
      private set

    override fun create(part: Int): String {
      val id = "part-$part"
      files[id] = ByteArrayOutputStream()
      return id
    }

    override fun append(id: String): OutputStream {
      appendCalls += 1
      val target = files.getValue(id)
      return if (closeFails) {
        object : OutputStream() {
          override fun write(b: Int) {
            target.write(b)
          }

          override fun write(bytes: ByteArray, offset: Int, length: Int) {
            target.write(bytes, offset, length)
          }

          override fun close() {
            closeCalls += 1
            throw IOException("close failed")
          }
        }
      } else {
        target
      }
    }

    override fun newest(): List<String> {
      if (newestFails) throw IOException("listing failed")
      return files.keys.reversed()
    }

    override fun delete(id: String) {
      files.remove(id)
    }
  }
}
