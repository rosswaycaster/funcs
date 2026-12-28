package com.rosswaycaster.funcs

import android.content.Context
import android.content.res.AssetManager
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import java.io.Closeable
import java.util.concurrent.Executors

/** Requests run off the UI thread. Completion handlers run on the main looper. */
class FuncsEngine(context: Context) : Closeable {
    private companion object {
        init { System.loadLibrary("funcs_native") }
    }

    private external fun nativeCreate(assets: AssetManager): Long
    private external fun nativeRequest(handle: Long, input: ByteArray): ByteArray
    private external fun nativeFree(handle: Long)

    private val main = Handler(Looper.getMainLooper())
    private val queue = Executors.newSingleThreadExecutor()
    private val engine = nativeCreate(context.assets).also { check(it != 0L) { "Cannot open Funcs assets" } }

    fun extract(text: String, schema: JSONObject, options: JSONObject = JSONObject(),
                completion: (Result<JSONObject>) -> Unit) =
        once("extract", text, schema, options, completion)

    fun extract(text: String, task: String, tier: String = "light",
                completion: (Result<JSONObject>) -> Unit) =
        once("extract", text, task, JSONObject().put("tier", tier), completion)

    fun intent(text: String, commands: JSONArray, options: JSONObject = JSONObject(),
               completion: (Result<JSONObject>) -> Unit) =
        once("intent", text, commands, options, completion)

    fun intent(text: String, task: String, options: JSONObject = JSONObject(),
               completion: (Result<JSONObject>) -> Unit) =
        once("intent", text, task, options, completion)

    private fun once(kind: String, text: String, definition: Any, options: JSONObject,
                     completion: (Result<JSONObject>) -> Unit) {
        val args = JSONArray().put(kind).put(definition).put(options).put(text)
        request(JSONObject().put("op", "once").put("args", args).toString()) { result ->
            completion(result.mapCatching {
                val reply = JSONObject(it)
                if (reply.has("error")) error(reply.getString("error"))
                reply.getJSONObject("value")
            })
        }
    }

    @Synchronized
    fun request(json: String, completion: (Result<String>) -> Unit) {
        if (queue.isShutdown) {
            main.post { completion(Result.failure(IllegalStateException("Engine closed"))) }
            return
        }
        queue.execute {
            val result = runCatching { nativeRequest(engine, json.encodeToByteArray()).decodeToString() }
            main.post { completion(result) }
        }
    }

    @Synchronized
    override fun close() {
        if (queue.isShutdown) return
        // Destruction follows every previously accepted call.
        queue.execute { nativeFree(engine) }
        queue.shutdown()
    }
}
