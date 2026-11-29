import type { LessonEntry } from '../domain/types'

const STORE_NAME = 'lessons'

export function openLessonDatabase(name = 'classvoice'): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: 'id' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open local lesson storage.'))
    request.onblocked = () => reject(new Error('Local lesson storage is blocked by another open tab.'))
  })
}

export function getLessons(database: IDBDatabase): Promise<LessonEntry[]> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readonly')
    const request = transaction.objectStore(STORE_NAME).getAll()
    request.onsuccess = () => resolve((request.result as LessonEntry[]).sort((a, b) => b.date.localeCompare(a.date)))
    request.onerror = () => reject(request.error ?? new Error('Could not read local lesson history.'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Reading local lesson history failed.'))
  })
}

export function putLesson(database: IDBDatabase, lesson: LessonEntry): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite')
    transaction.objectStore(STORE_NAME).put(lesson)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('Could not save the lesson locally.'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Saving the lesson locally failed.'))
  })
}
