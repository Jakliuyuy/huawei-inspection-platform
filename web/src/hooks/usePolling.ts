import { useEffect, useEffectEvent } from 'react'

/**
 * 智能串行轮询 Hook（Design System 2.0）：
 * 1. 采用 setTimeout 串行链式调度，上一次异步请求完成后才计时下一次，彻底杜绝慢请求堆叠；
 * 2. 监听页面可见性（visibilitychange）：切到后台标签页自动挂起轮询，切回前台立即秒刷一次并恢复调度。
 */
export function usePolling(
  callback: () => void | Promise<void>,
  enabled: boolean,
  delay: number,
): void {
  const onPoll = useEffectEvent(async () => {
    await callback()
  })

  useEffect(() => {
    if (!enabled) return

    let cancelled = false
    let timer: number | undefined
    let inFlight = false

    const clearTimer = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer)
        timer = undefined
      }
    }

    const scheduleNext = () => {
      clearTimer()
      if (cancelled || document.visibilityState === 'hidden') return
      timer = window.setTimeout(() => {
        void runOnce()
      }, delay)
    }

    const runOnce = async () => {
      if (cancelled || inFlight || document.visibilityState === 'hidden') return
      inFlight = true
      try {
        await onPoll()
      } catch {
        /* 回调自身负责错误处理；此处兜底确保轮询链不断裂 */
      } finally {
        inFlight = false
        scheduleNext()
      }
    }

    const handleVisibilityChange = () => {
      if (cancelled) return
      if (document.visibilityState === 'hidden') {
        clearTimer()
      } else {
        clearTimer()
        void runOnce()
      }
    }

    if (document.visibilityState !== 'hidden') {
      void runOnce()
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      cancelled = true
      clearTimer()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [delay, enabled])
}
