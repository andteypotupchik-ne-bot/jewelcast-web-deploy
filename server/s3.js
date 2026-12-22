import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import fs from 'node:fs'
import { pipeline } from 'node:stream/promises'

function envBoolean(name, fallback) {
  const raw = String(process.env[name] ?? '').trim().toLowerCase()
  if (!raw) return fallback
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true
  if (['0', 'false', 'no', 'off'].includes(raw)) return false
  return fallback
}

const bucket = String(process.env.S3_BUCKET || '').trim()
const accessKeyId = String(process.env.S3_ACCESS_KEY_ID || '').trim()
const secretAccessKey = String(process.env.S3_SECRET_ACCESS_KEY || '').trim()
const endpoint = String(process.env.S3_ENDPOINT || '').trim()
const region = String(process.env.S3_REGION || (endpoint ? 'auto' : 'us-east-1')).trim()
const forcePathStyle = envBoolean('S3_FORCE_PATH_STYLE', Boolean(endpoint))
const keyPrefix = String(process.env.S3_KEY_PREFIX || 'uploads/').replace(/^\/+/, '').replace(/\/?$/, '/')

let client = null

export function isS3Configured() {
  return Boolean(bucket && accessKeyId && secretAccessKey)
}

export function getS3Location() {
  return {
    bucket,
    endpoint: endpoint || 'aws',
    region,
    keyPrefix,
  }
}

function getClient() {
  if (!isS3Configured()) throw new Error('S3 не настроен')
  if (!client) {
    client = new S3Client({
      region,
      credentials: { accessKeyId, secretAccessKey },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      ...(endpoint ? { endpoint, forcePathStyle } : {}),
    })
  }
  return client
}

function objectKey(name) {
  return `${keyPrefix}${name}`
}

export async function putS3File(name, buffer) {
  await getClient().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: objectKey(name),
      Body: buffer,
      ContentType: 'model/stl',
    }),
  )
}

export async function getS3File(name) {
  try {
    const result = await getClient().send(new GetObjectCommand({ Bucket: bucket, Key: objectKey(name) }))
    if (!result.Body) return null
    return Buffer.from(await result.Body.transformToByteArray())
  } catch (error) {
    if (error?.name === 'NoSuchKey' || error?.$metadata?.httpStatusCode === 404) return null
    throw error
  }
}

export async function downloadS3FileToFile(name, destination) {
  try {
    const result = await getClient().send(new GetObjectCommand({ Bucket: bucket, Key: objectKey(name) }))
    if (!result.Body) return false
    await pipeline(result.Body, fs.createWriteStream(destination))
    return true
  } catch (error) {
    if (error?.name === 'NoSuchKey' || error?.$metadata?.httpStatusCode === 404) return false
    throw error
  }
}

export async function deleteS3File(name) {
  await getClient().send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey(name) }))
}

export async function headS3File(name) {
  try {
    const result = await getClient().send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey(name) }))
    const size = Number(result.ContentLength)
    return Number.isFinite(size) ? { size } : { size: 0 }
  } catch (error) {
    if (error?.$metadata?.httpStatusCode === 404 || error?.name === 'NotFound' || error?.name === 'NoSuchKey') return null
    throw error
  }
}

export async function getS3FileRange(name, start, end) {
  const result = await getClient().send(
    new GetObjectCommand({ Bucket: bucket, Key: objectKey(name), Range: `bytes=${start}-${end}` }),
  )
  if (!result.Body) return Buffer.alloc(0)
  return Buffer.from(await result.Body.transformToByteArray())
}

export async function presignS3Put(name, expiresIn = 300, contentLength = null) {
  const input = { Bucket: bucket, Key: objectKey(name), ContentType: 'model/stl' }
  const options = { expiresIn }
  if (Number.isInteger(contentLength) && contentLength > 0) {
    // Подписываем Content-Length: загрузка по URL возможна только с заявленным размером
    input.ContentLength = contentLength
    options.signableHeaders = new Set(['content-length', 'content-type'])
  }
  return getSignedUrl(getClient(), new PutObjectCommand(input), options)
}
