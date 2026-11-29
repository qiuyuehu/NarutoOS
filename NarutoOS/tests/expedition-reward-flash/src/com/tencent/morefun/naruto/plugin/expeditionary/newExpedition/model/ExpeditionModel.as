package com.tencent.morefun.naruto.plugin.expeditionary.newExpedition.model
{
    import flash.events.Event;
    import flash.events.EventDispatcher;
    import flash.geom.Point;

    public final class ExpeditionModel extends EventDispatcher
    {
        public static const UPDATA_BOX_DATA:String = "UPDATA_BOX_DATA";
        private static const singleton:ExpeditionModel = new ExpeditionModel();
        public var expeditionInfo:Object;
        public var to:Point;

        public static function getIns():ExpeditionModel { return singleton; }

        public function updateReward():void
        {
            expeditionInfo.boxDataAry[0].state = 2;
        }

        public function publishRewardUpdate():void
        {
            dispatchEvent(new Event(UPDATA_BOX_DATA));
        }
    }
}
