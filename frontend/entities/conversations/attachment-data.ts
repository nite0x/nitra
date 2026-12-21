import {uiText} from "@/shared/i18n"

export function attachmentData(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "")
    reader.onerror = () => reject(new Error(uiText("无法读取文件，请重新添加")))
    reader.readAsDataURL(file)
  })
}
