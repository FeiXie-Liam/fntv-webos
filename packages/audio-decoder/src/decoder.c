// Minimal audio-only FFmpeg binding. No video decoder or encoder is included.
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <libavcodec/avcodec.h>
#include <libavutil/channel_layout.h>
#include <libavutil/mathematics.h>
#include <libswresample/swresample.h>

typedef struct {
    AVCodecContext *codec;
    AVFrame *frame;
    SwrContext *swr;
    AVChannelLayout input_layout;
    int input_format, input_rate;
    float *pcm;
    int capacity, frames;
    double pts, fallback_pts;
} Decoder;

Decoder *decoder_open(const char *name, int rate, int channels,
                      const uint8_t *extra, int extra_size) {
    const AVCodec *codec = avcodec_find_decoder_by_name(name);
    if (!codec) return NULL;
    Decoder *d = calloc(1, sizeof(*d));
    if (!d) return NULL;
    d->codec = avcodec_alloc_context3(codec);
    d->frame = av_frame_alloc();
    if (!d->codec || !d->frame) goto fail;
    d->codec->pkt_timebase = (AVRational){1, 1000000};
    d->codec->sample_rate = rate;
    av_channel_layout_default(&d->codec->ch_layout, channels);
    d->codec->thread_count = 1;
    if (extra_size > 0) {
        d->codec->extradata = av_mallocz(extra_size + AV_INPUT_BUFFER_PADDING_SIZE);
        if (!d->codec->extradata) goto fail;
        memcpy(d->codec->extradata, extra, extra_size);
        d->codec->extradata_size = extra_size;
    }
    if (avcodec_open2(d->codec, codec, NULL) < 0) goto fail;
    return d;
fail:
    avcodec_free_context(&d->codec);
    av_frame_free(&d->frame);
    free(d);
    return NULL;
}

int decoder_send(Decoder *d, const uint8_t *data, int size, double pts) {
    if (!d || !data || size <= 0) return AVERROR(EINVAL);
    AVPacket *packet = av_packet_alloc();
    if (!packet) return AVERROR(ENOMEM);
    int ret = av_new_packet(packet, size);
    if (ret < 0) { av_packet_free(&packet); return ret; }
    memcpy(packet->data, data, size);
    packet->pts = packet->dts = llround(pts * 1000000.0);
    d->fallback_pts = pts;
    ret = avcodec_send_packet(d->codec, packet);
    av_packet_free(&packet);
    return ret;
}

int decoder_flush(Decoder *d) { return avcodec_send_packet(d->codec, NULL); }

int decoder_receive(Decoder *d) {
    int ret = avcodec_receive_frame(d->codec, d->frame);
    if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF) return 0;
    if (ret < 0) return ret;
    AVFrame *frame = d->frame;
    if (!d->swr || d->input_format != frame->format || d->input_rate != frame->sample_rate ||
        av_channel_layout_compare(&d->input_layout, &frame->ch_layout)) {
        swr_free(&d->swr);
        av_channel_layout_uninit(&d->input_layout);
        av_channel_layout_copy(&d->input_layout, &frame->ch_layout);
        d->input_format = frame->format;
        d->input_rate = frame->sample_rate;
        AVChannelLayout stereo = AV_CHANNEL_LAYOUT_STEREO;
        ret = swr_alloc_set_opts2(&d->swr, &stereo, AV_SAMPLE_FMT_FLT, 48000,
                                &frame->ch_layout, frame->format, frame->sample_rate, 0, NULL);
        if (ret < 0 || (ret = swr_init(d->swr)) < 0) return ret;
    }
    int64_t delay = swr_get_delay(d->swr, frame->sample_rate);
    int count = av_rescale_rnd(delay + frame->nb_samples, 48000,
                              frame->sample_rate, AV_ROUND_UP);
    if (count > d->capacity) {
        float *next = av_realloc(d->pcm, (size_t)count * 2 * sizeof(float));
        if (!next) return AVERROR(ENOMEM);
        d->pcm = next;
        d->capacity = count;
    }
    uint8_t *output[] = {(uint8_t *)d->pcm};
    ret = swr_convert(d->swr, output, count, (const uint8_t **)frame->extended_data, frame->nb_samples);
    if (ret < 0) return ret;
    d->frames = ret;
    int64_t timestamp = frame->best_effort_timestamp;
    if (timestamp == AV_NOPTS_VALUE) timestamp = frame->pts;
    d->pts = timestamp == AV_NOPTS_VALUE ? d->fallback_pts : timestamp / 1000000.0;
    d->pts -= (double)delay / frame->sample_rate;
    d->fallback_pts = d->pts + ret / 48000.0;
    av_frame_unref(frame);
    return ret;
}

float *decoder_data(Decoder *d) { return d->pcm; }
double decoder_pts(Decoder *d) { return d->pts; }

void decoder_close(Decoder *d) {
    if (!d) return;
    avcodec_free_context(&d->codec);
    av_frame_free(&d->frame);
    swr_free(&d->swr);
    av_channel_layout_uninit(&d->input_layout);
    av_free(d->pcm);
    free(d);
}
